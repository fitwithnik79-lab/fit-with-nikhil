import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { User, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { DynamicKineticLogo } from './DynamicKineticLogo';
import { collection, query, where, addDoc, serverTimestamp, doc, updateDoc, setDoc, getDoc, getDocs, orderBy, deleteDoc, limit, increment, startAfter, QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import { db, storage, auth } from '../lib/firebase';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { UserProfile, Workout, Exercise, Feedback, WorkoutTemplate, BodyMetrics, Message, Habit, HabitLog, Goal, MessageTemplate, ClientType, WeeklyCheckIn, ExerciseLibraryItem } from '../types';
import { handleFirestoreError, getReadableFirestoreError, OperationType } from '../lib/firestoreErrors';
import { isDeepEqual, sanitizeFirestorePayload, invalidateCache } from '../lib/firestoreCache';
import {
  CACHE_KEYS,
  fetchExerciseLibrary,
  fetchAllTemplates,
  fetchNutritionTemplates,
  fetchMessageTemplates,
  fetchFrequentFoods,
  fetchAdminProfile,
  fetchClientWorkouts,
  fetchClientFeedback,
  fetchClientActiveNutritionPlan,
  invalidateClientCaches,
} from '../lib/firestoreQueries';
import { searchExerciseVideos, parseWorkoutFile, analyzeNutritionFile } from '../lib/gemini';
import { getFileContentAsText } from '../lib/fileParser';
import { 
  extractAllVaultExercises, 
  enrichExercisesWithVault, 
  enrichProgramWithVault, 
  findVaultExerciseMatch, 
  isDirectVideoLink, 
  saveExercisesToGlobalLibrary, 
  upsertCustomExerciseToLibrary,
  updateLibraryExerciseLink, 
  deleteExerciseFromGlobalLibrary, 
  normalizeExerciseName, 
  sanitizeExerciseDocId, 
  GLOBAL_EXERCISE_LIBRARY_COLLECTION,
  LEGACY_EXERCISE_LIBRARY_COLLECTION,
  VaultExerciseItem 
} from '../lib/vaultExerciseHelper';
import { ExerciseAutocompleteInput } from './ExerciseAutocompleteInput';
import { triggerPushNotification, sendInAppNotification } from '../lib/notifications';
import { SAMPLE_PROGRAMS, WEEKLY_PROGRAMS, WORKOUT_TEMPLATES } from '../constants/workoutTemplates';
import { NUTRITION_TEMPLATES } from '../constants/nutritionTemplates';
import { NutritionPlan, NutritionTemplate } from '../types';
import { Plus, Users, Calendar, CheckCircle, ExternalLink, ChevronRight, Search, Activity, Clock, MessageSquare, Trash2, Edit2, ChevronDown, ChevronUp, Save, Download, Layout, Copy, ChevronLeft, Play, Sparkles, Loader2, Droplets, Footprints, Flame, Scale, LayoutDashboard, X, Bell, Send, BookOpen, Layers, Upload, Youtube, Utensils, Shield, Zap, ArrowRight, Check, Target, RefreshCcw, Circle, Settings, Camera, TrendingUp, Calculator, Dumbbell, FileSearch, FileType, FileText, Mic, Volume2, UserPlus, Mail, Link, Link as LinkIcon, Key, Share2, MessageCircle, Video, Film, Wand2, PlaySquare, CheckCircle2, HelpCircle, FileSpreadsheet } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, playNotificationSound, getAvatarUrl } from '../lib/utils';
import { VoiceNoteRecorder } from './VoiceNoteRecorder';
import Chat from './Chat';
import { GoogleSheetsSyncWidget } from './GoogleSheetsSyncWidget';
import { AdminKPICommandBar } from './AdminKPICommandBar';
import { PulseGrid } from './PulseGrid';
import { ProgramTemplate } from '../types';
import { seedDemoRosterAndPlans } from '../lib/rosterSeeder';
import { addDays, startOfToday } from 'date-fns';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area, BarChart, Bar, Cell } from 'recharts';
import { 
  format, 
  startOfMonth, 
  endOfMonth, 
  startOfWeek, 
  endOfWeek, 
  eachDayOfInterval, 
  isSameMonth, 
  isSameDay, 
  addMonths, 
  subMonths,
  isToday,
  parseISO,
  differenceInDays,
  subDays,
  startOfDay
} from 'date-fns';

const bentoContainerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1,
      delayChildren: 0.05
    }
  }
};

const bentoItemVariants = {
  hidden: { opacity: 0, y: 30 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      type: "spring" as const,
      stiffness: 100,
      damping: 15
    }
  }
};

interface AdminDashboardProps {
  user: User;
  profile: UserProfile;
  onEnterPreview?: (clientId: string) => void;
}

export default function AdminDashboard({ user, profile, onEnterPreview }: AdminDashboardProps) {
  const [clients, setClients] = useState<UserProfile[]>([]);
  const clientsRef = useRef<UserProfile[]>([]);
  useEffect(() => {
    clientsRef.current = clients;
  }, [clients]);
  const [selectedClient, setSelectedClient] = useState<UserProfile | null>(null);
  const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
  const [selectedFeedbackForDetails, setSelectedFeedbackForDetails] = useState<Feedback | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'dash' | 'clients' | 'tracker' | 'calendar' | 'broadcast' | 'templates' | 'settings' | 'pulse'>('dash');
  const [weeklyCheckIns, setWeeklyCheckIns] = useState<WeeklyCheckIn[]>([]);
  const [showChat, setShowChat] = useState(false);
  const [toast, setToast] = useState<{ message: string, type: 'success' | 'error' } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{ title: string, message: string, onConfirm: () => void } | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [clientHabits, setClientHabits] = useState<Habit[]>([]);
  const [clientGoals, setClientGoals] = useState<Goal[]>([]);
  const [clientHabitLogs, setClientHabitLogs] = useState<HabitLog[]>([]);
  const [clientSearch, setClientSearch] = useState('');
  const [clientStatusTab, setClientStatusTab] = useState<'active' | 'inactive' | 'all'>('active');
  const [isSeeding, setIsSeeding] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Client Invite & Credentials management state
  const [inviteClientModal, setInviteClientModal] = useState<UserProfile | null>(null);
  const [showAddClientModal, setShowAddClientModal] = useState(false);
  const [newClientForm, setNewClientForm] = useState({
    displayName: '',
    email: '',
    clientType: 'fitness' as ClientType,
    programGoals: ''
  });
  const [editingClientEmail, setEditingClientEmail] = useState('');
  const [isSavingClientCreds, setIsSavingClientCreds] = useState(false);
  const [copiedInviteText, setCopiedInviteText] = useState(false);

  const [clientsError, setClientsError] = useState<string | null>(null);
  const [hasMoreClients, setHasMoreClients] = useState(false);
  const [loadingMoreClients, setLoadingMoreClients] = useState(false);
  const lastClientDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const loadingAllSearchRef = useRef(false);

  // On-demand bounded Coaching Insights state
  const [insightsLoaded, setInsightsLoaded] = useState(false);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [insightsError, setInsightsError] = useState<string | null>(null);

  // Bounded feedbacks & messages refresh state
  const [feedbacksLoading, setFeedbacksLoading] = useState(false);
  const [feedbacksError, setFeedbacksError] = useState<string | null>(null);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [clientMetaLoading, setClientMetaLoading] = useState(false);
  const [workoutRefreshKey, setWorkoutRefreshKey] = useState(0);

  const CLIENTS_PAGE_SIZE = 20;

  const fetchClientsPage = useCallback(async (reset = false) => {
    if (!auth.currentUser) return;
    if (reset) {
      setLoading(true);
      lastClientDocRef.current = null;
    } else {
      setLoadingMoreClients(true);
    }
    setClientsError(null);

    try {
      const q = !reset && lastClientDocRef.current
        ? query(collection(db, 'users'), where('role', '==', 'client'), startAfter(lastClientDocRef.current), limit(CLIENTS_PAGE_SIZE))
        : query(collection(db, 'users'), where('role', '==', 'client'), limit(CLIENTS_PAGE_SIZE));

      const snapshot = await getDocs(q);
      const pageData = snapshot.docs.map(d => ({ uid: d.id, ...d.data() }) as UserProfile);

      lastClientDocRef.current = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
      setHasMoreClients(snapshot.docs.length === CLIENTS_PAGE_SIZE);

      if (reset) {
        setClients(pageData);
      } else {
        setClients(prev => {
          const existingIds = new Set(prev.map(c => c.uid));
          const deduped = pageData.filter(c => !existingIds.has(c.uid));
          return [...prev, ...deduped];
        });
      }
    } catch (error) {
      console.error('Error fetching clients page:', error);
      setClientsError(getReadableFirestoreError(error));
    } finally {
      setLoading(false);
      setLoadingMoreClients(false);
    }
  }, []);

  // Load remaining client pages when coach searches and more pages exist
  useEffect(() => {
    if (!clientSearch.trim() || !hasMoreClients || loadingMoreClients || loadingAllSearchRef.current) return;
    loadingAllSearchRef.current = true;
    const loadRemainingForSearch = async () => {
      try {
        let cursor = lastClientDocRef.current;
        let more = true;
        const collected: UserProfile[] = [];
        while (more && cursor) {
          const snap = await getDocs(query(collection(db, 'users'), where('role', '==', 'client'), startAfter(cursor), limit(CLIENTS_PAGE_SIZE)));
          collected.push(...snap.docs.map(d => ({ uid: d.id, ...d.data() }) as UserProfile));
          cursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
          more = snap.docs.length === CLIENTS_PAGE_SIZE;
        }
        lastClientDocRef.current = cursor;
        setHasMoreClients(false);
        if (collected.length > 0) {
          setClients(prev => {
            const existingIds = new Set(prev.map(c => c.uid));
            return [...prev, ...collected.filter(c => !existingIds.has(c.uid))];
          });
        }
      } catch (err) {
        console.error('Error loading clients for search:', err);
      } finally {
        loadingAllSearchRef.current = false;
      }
    };
    loadRemainingForSearch();
  }, [clientSearch, hasMoreClients, loadingMoreClients]);

  const handleSeedRoster = async () => {
    if (!(import.meta as any).env?.DEV) {
      showToast("Failsafe database seeding is disabled in production.", "error");
      return;
    }
    setIsSeeding(true);
    try {
      await seedDemoRosterAndPlans();
      await fetchClientsPage(true);
      showToast("Roster of 21 active athletes successfully restored!", "success");
    } catch (err: any) {
      console.error("Failsafe roster seeding failed:", err);
      showToast("Seeding failed: " + err.message, "error");
    } finally {
      setIsSeeding(false);
    }
  };
  
  // New states for intelligence logic (loaded on demand with bounded queries)
  const [allWorkouts, setAllWorkouts] = useState<Workout[]>([]);
  const [allNutritionPlans, setAllNutritionPlans] = useState<NutritionPlan[]>([]);
  const [allGoals, setAllGoals] = useState<Goal[]>([]);
  const [allHabitLogs, setAllHabitLogs] = useState<HabitLog[]>([]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('app-tab-changed', { 
      detail: { tab: activeTab, role: 'admin' } 
    }));
  }, [activeTab]);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  const sendScheduledExercisesReminder = async (client: UserProfile) => {
    try {
      let clientWorkouts = allWorkouts.filter(w => w.clientId === client.uid);
      if (clientWorkouts.length === 0) {
        clientWorkouts = await fetchClientWorkouts(client.uid);
      }
      const clientGoals = allGoals.filter(g => g.clientId === client.uid && g.status === 'in-progress');
      
      const nextWorkout = clientWorkouts.find(w => {
        const hasIncomplete = w.exercises?.some(e => !e.isCompleted) ?? false;
        return hasIncomplete;
      }) || clientWorkouts[0];
      
      const goalsText = clientGoals.slice(0, 2).map(g => `"${g.title}"`).join(', ');
      const workoutText = nextWorkout 
        ? `Week ${nextWorkout.weekNumber} Day ${nextWorkout.dayNumber} custom routine` 
        : `your elite training routine`;
        
      const textMessage = `Hey ${client.displayName || 'athlete'}! This is your elite physical coach checking in. 🚀 Your active workout exercises are scheduled: ${workoutText}. Keep striving to crush your goals: ${goalsText || 'your customized targets'}. Consistency is absolute key to dominance. Hit the gym and log your progress! 💪🔥`;
      
      await addDoc(collection(db, 'messages'), {
        senderId: user.uid,
        receiverId: client.uid,
        participants: [user.uid, client.uid],
        text: textMessage,
        isRead: false,
        type: 'reminder',
        createdAt: serverTimestamp()
      });
      
      showToast(`Training reminder delivered to ${client.displayName}!`, 'success');
    } catch (e) {
      console.error("Error sending routine notification:", e);
      showToast("Unable to deliver schedule notification.", "error");
    }
  };

  const confirmAction = (title: string, message: string, onConfirm: () => void) => {
    setConfirmModal({ title, message, onConfirm });
  };

  const [clientViewTab, setClientViewTab] = useState<'program' | 'dashboard' | 'chat' | 'nutrition'>('program');

  useEffect(() => {
    fetchClientsPage(true);
  }, [fetchClientsPage]);

  const loadCoachingInsights = useCallback(async () => {
    if (!auth.currentUser) return;
    setInsightsLoading(true);
    setInsightsError(null);
    try {
      const [workoutsRes, nutritionRes, goalsRes, logsRes, checkInsRes] = await Promise.allSettled([
        getDocs(query(collection(db, 'workouts'), orderBy('createdAt', 'desc'), limit(50))),
        getDocs(query(collection(db, 'nutritionPlans'), where('isActive', '==', true), limit(50))),
        getDocs(query(collection(db, 'goals'), limit(50))),
        getDocs(query(collection(db, 'habitLogs'), limit(50))),
        getDocs(query(collection(db, 'weeklyCheckIns'), orderBy('submittedAt', 'desc'), limit(50))),
      ]);

      const errs: string[] = [];
      if (workoutsRes.status === 'fulfilled') {
        setAllWorkouts(workoutsRes.value.docs.map(d => ({ id: d.id, ...d.data() } as Workout)));
      } else {
        errs.push(getReadableFirestoreError(workoutsRes.reason));
      }

      if (nutritionRes.status === 'fulfilled') {
        setAllNutritionPlans(nutritionRes.value.docs.map(d => ({ id: d.id, ...d.data() } as NutritionPlan)));
      } else {
        errs.push(getReadableFirestoreError(nutritionRes.reason));
      }

      if (goalsRes.status === 'fulfilled') {
        setAllGoals(goalsRes.value.docs.map(d => ({ id: d.id, ...d.data() } as Goal)));
      } else {
        errs.push(getReadableFirestoreError(goalsRes.reason));
      }

      if (logsRes.status === 'fulfilled') {
        setAllHabitLogs(logsRes.value.docs.map(d => ({ id: d.id, ...d.data() } as HabitLog)));
      } else {
        errs.push(getReadableFirestoreError(logsRes.reason));
      }

      if (checkInsRes.status === 'fulfilled') {
        setWeeklyCheckIns(checkInsRes.value.docs.map(d => ({ id: d.id, ...d.data() } as WeeklyCheckIn)));
      } else {
        errs.push(getReadableFirestoreError(checkInsRes.reason));
      }

      if (errs.length > 0) {
        setInsightsError(errs[0]);
      }
      setInsightsLoaded(true);
    } catch (error) {
      setInsightsError(getReadableFirestoreError(error));
    } finally {
      setInsightsLoading(false);
    }
  }, []);

  const loadWeeklyCheckInsOnly = useCallback(async () => {
    if (!auth.currentUser) return;
    setInsightsLoading(true);
    setInsightsError(null);
    try {
      const snap = await getDocs(query(collection(db, 'weeklyCheckIns'), orderBy('submittedAt', 'desc'), limit(50)));
      setWeeklyCheckIns(snap.docs.map(d => ({ id: d.id, ...d.data() } as WeeklyCheckIn)));
    } catch (error) {
      setInsightsError(getReadableFirestoreError(error));
    } finally {
      setInsightsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'pulse' && !insightsLoaded && weeklyCheckIns.length === 0 && !insightsLoading) {
      loadWeeklyCheckInsOnly();
    }
  }, [activeTab, insightsLoaded, weeklyCheckIns.length, insightsLoading, loadWeeklyCheckInsOnly]);

  const activeClients = useMemo(() => {
    return clients.filter(c => (c.status || 'active') === 'active');
  }, [clients]);

  const expiringPlans = useMemo(() => {
    return activeClients.map(client => {
      const clientWorkouts = allWorkouts.filter(w => w.clientId === client.uid);
      const latestWorkout = clientWorkouts[0]; // Ordered by createdAt desc
      const nutritionPlan = allNutritionPlans.find(np => np.clientId === client.uid && np.isActive);
      
      const reasons = [];
      if (latestWorkout && latestWorkout.weekNumber >= 4) {
        reasons.push({ type: 'workout', label: `Final Week (${latestWorkout.weekNumber})` });
      }
      
      const clientGoals = allGoals.filter(g => g.clientId === client.uid && g.status === 'in-progress');
      const upcomingGoal = clientGoals.find(g => g.deadline && differenceInDays(new Date(g.deadline), new Date()) <= 3);
      if (upcomingGoal) {
        reasons.push({ type: 'goal', label: `Goal Deadline Soon: ${upcomingGoal.title}` });
      }

      if (reasons.length > 0) {
        return { client, reasons };
      }
      return null;
    }).filter(Boolean);
  }, [activeClients, allWorkouts, allNutritionPlans, allGoals]);

  const milestones = useMemo(() => {
    return activeClients.map(client => {
      const goals = allGoals.filter(g => g.clientId === client.uid);
      const completedRecentGoal = goals.find(g => g.status === 'completed' && g.createdAt && differenceInDays(new Date(), g.createdAt.toDate ? g.createdAt.toDate() : new Date()) <= 7);
      
      const clientLogs = allHabitLogs.filter(l => l.clientId === client.uid && l.completed);
      const recentLogs = clientLogs.filter(l => differenceInDays(new Date(), new Date(l.date)) <= 7);
      
      const achievements = [];
      if (client.streak && client.streak >= 7) {
        achievements.push({ type: 'streak', label: `${client.streak} Day Streak!` });
      }
      if (completedRecentGoal) {
        achievements.push({ type: 'goal', label: `Target Hit: ${completedRecentGoal.title}` });
      }
      if (recentLogs.length >= 5) {
        achievements.push({ type: 'consistency', label: 'Consistency Elite (5+ Habits/Week)' });
      }

      if (achievements.length > 0) {
        return { client, achievements };
      }
      return null;
    }).filter(Boolean);
  }, [activeClients, allGoals, allHabitLogs]);

  const programmingLeads = useMemo(() => {
    if (!insightsLoaded) return [];
    return activeClients.filter(client => {
      const hasWorkouts = allWorkouts.some(w => w.clientId === client.uid);
      return !hasWorkouts;
    }).map(client => {
      const signupDate = client.createdAt?.toDate ? client.createdAt.toDate() : new Date();
      const daysSinceSignup = differenceInDays(new Date(), signupDate);
      return { client, daysSinceSignup };
    }).sort((a, b) => b.daysSinceSignup - a.daysSinceSignup);
  }, [activeClients, allWorkouts, insightsLoaded]);

  const athleteIntelligence = useMemo(() => {
    return activeClients.map(client => {
      const clientWorkouts = allWorkouts.filter(w => w.clientId === client.uid);
      const totalAssigned = clientWorkouts.length;
      
      const clientFeedbacks = feedbacks.filter(f => f.clientId === client.uid);
      const completedWorkouts = clientFeedbacks.filter(f => f.completionStatus).length;
      
      const adherenceRate = totalAssigned > 0 ? Math.round((completedWorkouts / totalAssigned) * 100) : 0;
      
      let status: 'Elite' | 'Good' | 'Needs Attention' = 'Needs Attention';
      if (adherenceRate >= 85) status = 'Elite';
      else if (adherenceRate >= 50) status = 'Good';
      
      const personalBests = clientFeedbacks.filter(f => {
        const note = (f.clientNote || '').toLowerCase();
        return note.includes('pr') || note.includes('pb') || note.includes('personal best') || note.includes('record') || note.includes('personal record') || note.includes('max') || note.includes('breakthrough');
      }).map(f => ({
        date: f.createdAt?.toDate ? f.createdAt.toDate() : new Date(),
        note: f.clientNote,
        workout: `Week ${f.weekNumber} Day ${f.dayNumber}`
      }));
      
      const activeGoals = allGoals.filter(g => g.clientId === client.uid && g.status === 'in-progress');
      const completedGoals = allGoals.filter(g => g.clientId === client.uid && g.status === 'completed');
      
      return {
        client,
        totalAssigned,
        completedWorkouts,
        adherenceRate,
        status,
        personalBests,
        activeGoalsCount: activeGoals.length,
        completedGoalsCount: completedGoals.length,
        activeGoals,
        completedGoals,
        streak: client.streak || 0
      };
    });
  }, [activeClients, allWorkouts, feedbacks, allGoals]);

  const filteredClientsList = useMemo(() => {
    return clients.filter((client) => {
      const queryStr = clientSearch.toLowerCase().trim();
      const nameMatch = client.displayName?.toLowerCase().includes(queryStr) || false;
      const emailMatch = client.email?.toLowerCase().includes(queryStr) || false;
      const matchesSearch = queryStr === '' || nameMatch || emailMatch;

      const currentStatus = client.status || 'active';
      let matchesStatus = true;
      if (clientStatusTab === 'active') {
        matchesStatus = currentStatus === 'active';
      } else if (clientStatusTab === 'inactive') {
        matchesStatus = currentStatus === 'inactive';
      }

      return matchesSearch && matchesStatus;
    });
  }, [clients, clientSearch, clientStatusTab]);

  const activeClientsCount = useMemo(() => clients.filter(c => (c.status || 'active') === 'active').length, [clients]);
  const inactiveClientsCount = useMemo(() => clients.filter(c => c.status === 'inactive').length, [clients]);

  useEffect(() => {
    if (loading || !insightsLoaded || clients.length === 0) return;

    const nudgeUsers = async () => {
      for (const item of programmingLeads) {
        // Condition: 3+ days since signup, no workouts, and nudge not yet sent
        if (item.daysSinceSignup >= 3 && !(item.client as any).welcomeNudgeSent) {
          try {
            await addDoc(collection(db, 'messages'), {
              senderId: user.uid,
              receiverId: item.client.uid,
              participants: [user.uid, item.client.uid],
              text: `Hey ${item.client.displayName?.split(' ')[0] || 'there'}! I noticed you signed up but haven't started a workout protocol yet. Feel free to ask me for a custom workout plan—I'm here to help you achieve your elite goals!`,
              createdAt: serverTimestamp(),
              type: 'motivation',
              isRead: false
            });

            await sendInAppNotification(
              item.client.uid,
              'Welcome Nudge',
              'Coach Nik sent you a message to help you get started!',
              'message'
            );
            
            await updateDoc(doc(db, 'users', item.client.uid), {
              welcomeNudgeSent: true
            }).catch(e => handleFirestoreError(e, OperationType.UPDATE, `users/${item.client.uid}`));

            setClients(prev => prev.map(c => c.uid === item.client.uid ? { ...c, welcomeNudgeSent: true } as any : c));
          } catch (e) {
            handleFirestoreError(e, OperationType.CREATE, 'messages');
          }
        }
      }
    };

    nudgeUsers();
  }, [programmingLeads, loading, insightsLoaded, user.uid]);

  const fetchRecentFeedbacks = useCallback(async () => {
    if (!auth.currentUser) return;
    setFeedbacksLoading(true);
    setFeedbacksError(null);
    try {
      const q = query(collection(db, 'feedback'), orderBy('createdAt', 'desc'), limit(30));
      const snapshot = await getDocs(q);
      setFeedbacks(snapshot.docs.map(d => ({ id: d.id, ...d.data() }) as Feedback));
    } catch (error) {
      console.error('Error fetching recent feedbacks:', error);
      setFeedbacksError(getReadableFirestoreError(error));
    } finally {
      setFeedbacksLoading(false);
    }
  }, []);

  const fetchRecentMessages = useCallback(async () => {
    if (!auth.currentUser || !user.uid) return;
    setMessagesLoading(true);
    setMessagesError(null);
    try {
      const q = query(
        collection(db, 'messages'),
        where('receiverId', '==', user.uid),
        limit(50)
      );
      const snapshot = await getDocs(q);
      const messageData = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() }) as Message)
        .sort((a, b) => {
          const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : (a.createdAt instanceof Date ? a.createdAt.getTime() : 0);
          const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : (b.createdAt instanceof Date ? b.createdAt.getTime() : 0);
          return timeB - timeA;
        })
        .slice(0, 20);
      setMessages(messageData);
    } catch (error) {
      console.error('Error fetching recent messages:', error);
      setMessagesError(getReadableFirestoreError(error));
    } finally {
      setMessagesLoading(false);
    }
  }, [user.uid]);

  useEffect(() => {
    fetchRecentFeedbacks();
    fetchRecentMessages();
  }, [fetchRecentFeedbacks, fetchRecentMessages]);

  const loadClientHabitsAndGoals = useCallback(async () => {
    const clientUid = selectedClient?.uid;
    if (!clientUid || !auth.currentUser) {
      setClientHabits([]);
      setClientGoals([]);
      setClientHabitLogs([]);
      return;
    }

    setClientMetaLoading(true);
    try {
      const sevenDaysAgo = format(subDays(new Date(), 7), 'yyyy-MM-dd');
      const [habitsRes, goalsRes, logsRes] = await Promise.allSettled([
        getDocs(query(collection(db, 'habits'), where('clientId', '==', clientUid))),
        getDocs(query(collection(db, 'goals'), where('clientId', '==', clientUid))),
        getDocs(query(collection(db, 'habitLogs'), where('clientId', '==', clientUid), where('date', '>=', sevenDaysAgo))),
      ]);

      if (habitsRes.status === 'fulfilled') {
        setClientHabits(habitsRes.value.docs.map(d => ({ id: d.id, ...d.data() }) as Habit));
      }
      if (goalsRes.status === 'fulfilled') {
        setClientGoals(goalsRes.value.docs.map(d => ({ id: d.id, ...d.data() }) as Goal));
      }
      if (logsRes.status === 'fulfilled') {
        setClientHabitLogs(logsRes.value.docs.map(d => ({ id: d.id, ...d.data() }) as HabitLog));
      }
    } catch (error) {
      console.error('Error loading client habits/goals:', error);
    } finally {
      setClientMetaLoading(false);
    }
  }, [selectedClient?.uid]);

  useEffect(() => {
    loadClientHabitsAndGoals();
  }, [loadClientHabitsAndGoals]);

  useEffect(() => {
    if (typeof window !== 'undefined' && "Notification" in window && window.Notification.permission === "default") {
      window.Notification.requestPermission();
    }
  }, []);

  const unreadMessagesCount = useMemo(() => {
    return messages.filter(m => !m.isRead).length;
  }, [messages]);

  return (
    <div className="space-y-12 pb-24 font-sans">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8">
        <div className="space-y-4">
          <div className="flex">
            <DynamicKineticLogo size="md" fixedRole="admin" fixedTab={activeTab} />
          </div>
          <div className="space-y-1">
            <h2 className="text-5xl md:text-6xl font-black tracking-tighter uppercase leading-[0.85]">
              Elite <span className="text-orange-500 italic">Coach</span> <br /> 
              Interface <span className="font-serif italic lowercase font-normal text-zinc-700">v2.0</span>
            </h2>
            <p className="text-zinc-500 font-medium text-lg">Overseeing {activeClients.length} active athletes performing at peak capacity.</p>
          </div>
          
          <div className="flex items-center gap-4 mt-6">
            <div className="flex -space-x-3">
              {clients.slice(0, 5).map((c, i) => (
                <div key={i} className="w-8 h-8 rounded-full border-2 border-zinc-900 overflow-hidden shadow-xl ring-2 ring-zinc-950">
                  <img src={getAvatarUrl(c.email || undefined, c.gender, c.photoURL)} className="w-full h-full object-cover" />
                </div>
              ))}
              {clients.length > 5 && (
                <div className="w-8 h-8 rounded-full bg-zinc-800 border-2 border-zinc-900 flex items-center justify-center text-[10px] font-black">
                  +{clients.length - 5}
                </div>
              )}
            </div>
          </div>
        </div>
        
         <div className="flex flex-wrap bg-zinc-950 p-1.5 rounded-3xl border border-white/5 shadow-2xl backdrop-blur-3xl">
          {[
            { id: 'dash', label: 'Actions', icon: LayoutDashboard },
            { id: 'clients', label: 'Athletes', icon: Users, badge: unreadMessagesCount },
            { id: 'tracker', label: 'Flow', icon: Activity },
            { id: 'pulse', label: 'Pulse', icon: Activity },
            { id: 'calendar', label: 'Plan', icon: Calendar },
            { id: 'broadcast', label: 'Broadcast', icon: Send },
            { id: 'templates', label: 'Vault', icon: BookOpen },
            { id: 'settings', label: 'Settings', icon: Settings },
          ].map((item) => (
            <motion.button
              key={item.id}
              onClick={() => setActiveTab(item.id as any)}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.97 }}
              className={cn(
                "flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs font-black uppercase tracking-widest transition-all relative group overflow-hidden",
                activeTab === item.id 
                  ? "text-white shadow-xl" 
                  : "text-zinc-500 hover:text-white"
              )}
            >
              {activeTab === item.id ? (
                <motion.div 
                  layoutId="adminActiveTab"
                  className="absolute inset-0 bg-orange-500 rounded-2xl shadow-lg shadow-orange-500/30"
                  transition={{ type: "spring", stiffness: 380, damping: 28 }}
                />
              ) : (
                <span className="absolute inset-0 rounded-2xl bg-white/0 group-hover:bg-white/5 transition-colors" />
              )}
              <item.icon className={cn("w-4 h-4 transition-transform group-hover:scale-110 relative z-10", activeTab === item.id ? "text-white" : "text-zinc-600")} />
              <span className="relative z-10">{item.label}</span>
              {item.badge ? (
                <span className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white text-[10px] font-black rounded-full flex items-center justify-center border-2 border-zinc-950 shadow-lg animate-bounce z-20">
                  {item.badge}
                </span>
              ) : null}
            </motion.button>
          ))}
        </div>
      </div>

      <AnimatePresence mode="wait">
        {activeTab === 'dash' && (
          <motion.div
            key="dash"
            variants={bentoContainerVariants}
            initial="hidden"
            animate="visible"
            exit={{ opacity: 0, y: -30 }}
            className="space-y-12"
          >
            <div className="bg-zinc-900/60 border border-white/5 rounded-3xl p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center text-orange-400 shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-black uppercase tracking-wider text-white">
                    Coaching Insights {insightsLoaded ? 'Loaded (Bounded Top 50)' : 'On-Demand Mode'}
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    {insightsError
                      ? <span className="text-red-400">{insightsError}</span>
                      : insightsLoaded
                        ? 'Showing bounded workout, goal, habit & check-in intelligence.'
                        : 'Load overview intelligence on demand to minimize Firestore reads.'}
                  </p>
                </div>
              </div>
              <button
                onClick={loadCoachingInsights}
                disabled={insightsLoading}
                className="px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-all shrink-0 shadow-lg shadow-orange-500/20"
              >
                {insightsLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />}
                {insightsLoading ? 'Loading...' : insightsLoaded ? 'Refresh Insights' : 'Load Coaching Insights'}
              </button>
            </div>

            <AdminKPICommandBar
              clients={clients}
              feedbacks={feedbacks}
              allWorkouts={allWorkouts}
              allHabitLogs={allHabitLogs}
              allGoals={allGoals}
              onNavigateToClients={() => setActiveTab('clients')}
              onNavigateToTracker={() => setActiveTab('tracker')}
            />

            {clients.length === 0 && (
              <motion.div 
                variants={bentoItemVariants}
                className="col-span-full bg-gradient-to-br from-zinc-900 to-zinc-950 border border-zinc-800 p-10 rounded-[40px] shadow-2xl relative overflow-hidden"
              >
                <div className="absolute top-0 right-0 w-96 h-96 bg-orange-500/5 rounded-full blur-3xl -mr-20 -mt-20 pointer-events-none" />
                <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-8 relative z-10">
                  <div className="space-y-6 max-w-2xl">
                    <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-orange-500/10 border border-orange-500/20 text-orange-400 text-xs font-black uppercase tracking-wider">
                      <Users className="w-4 h-4" /> Coach Onboarding
                    </div>
                    <h3 className="text-3xl font-black italic tracking-tight uppercase leading-none">
                      Add Your <span className="text-orange-500 font-extrabold">First Client</span>
                    </h3>
                    <p className="text-zinc-400 text-sm leading-relaxed">
                      Your coaching portal is active and online. Connect with your athletes by sharing your portal invitation link. Once they register and sign in, their profile will automatically sync and populate in your dashboard.
                    </p>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                      <div className="bg-zinc-950/50 rounded-2xl p-4 border border-zinc-800/60">
                        <span className="text-orange-500 font-black text-lg block mb-1">Step 1</span>
                        <span className="text-zinc-300 text-xs font-semibold">Copy Portal Link</span>
                        <p className="text-zinc-500 text-[11px] mt-1">Copy and share your portal URL with athletes.</p>
                      </div>
                      <div className="bg-zinc-950/50 rounded-2xl p-4 border border-zinc-800/60">
                        <span className="text-orange-500 font-black text-lg block mb-1">Step 2</span>
                        <span className="text-zinc-300 text-xs font-semibold">Athlete Sign-up</span>
                        <p className="text-zinc-500 text-[11px] mt-1">They log in using their own Google account.</p>
                      </div>
                      <div className="bg-zinc-950/50 rounded-2xl p-4 border border-zinc-800/60">
                        <span className="text-orange-500 font-black text-lg block mb-1">Step 3</span>
                        <span className="text-zinc-300 text-xs font-semibold">Roster Synced</span>
                        <p className="text-zinc-500 text-[11px] mt-1">Begin programming custom fitness splits!</p>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 justify-center min-w-[280px]">
                    <motion.button
                      whileHover={{ scale: 1.02 }}
                      whileTap={{ scale: 0.98 }}
                      onClick={() => {
                        navigator.clipboard.writeText(window.location.origin);
                        setCopiedLink(true);
                        showToast("Invitation Link Copied!", "success");
                        setTimeout(() => setCopiedLink(false), 2000);
                      }}
                      className="px-6 py-4 bg-orange-500 hover:bg-orange-600 text-white font-black uppercase tracking-wider text-xs rounded-2xl flex items-center justify-center gap-3 shadow-xl shadow-orange-950/50 transition-all border border-orange-400/20 cursor-pointer"
                    >
                      {copiedLink ? (
                        <>
                          <Check className="w-5 h-5" />
                          Link Copied!
                        </>
                      ) : (
                        <>
                          <Copy className="w-5 h-5" />
                          Copy Invitation Link
                        </>
                      )}
                    </motion.button>

                    {(import.meta as any).env?.DEV && (
                      <div className="border-t border-zinc-800 mt-2 pt-4">
                        <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-extrabold mb-2 text-center">Local Dev Utility</p>
                        <motion.button
                          whileHover={{ scale: 1.02 }}
                          whileTap={{ scale: 0.98 }}
                          onClick={handleSeedRoster}
                          disabled={isSeeding}
                          className="w-full px-6 py-3 bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-orange-500/30 text-zinc-400 hover:text-zinc-200 font-bold uppercase tracking-wider text-[10px] rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer"
                        >
                          {isSeeding ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Seeding Demo...
                            </>
                          ) : (
                            <>
                              <RefreshCcw className="w-3.5 h-3.5" />
                              Seed Demo Roster
                            </>
                          )}
                        </motion.button>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            )}

            {/* Strategic Awareness: Expiring, Milestones & Programming Leads */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Critical Transitions (Expiring Plans) */}
              <motion.div variants={bentoItemVariants} className="space-y-6">
                <div className="flex items-center justify-between px-2">
                  <h3 className="text-xl font-black uppercase italic tracking-tighter flex items-center gap-3">
                    <Clock className="w-5 h-5 text-red-500" />
                    Critical <span className="text-zinc-700">Transitions</span>
                  </h3>
                  <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest bg-zinc-900 px-3 py-1 rounded-full">
                    {expiringPlans.length} Action Items
                  </span>
                </div>
                
                <div className="space-y-3">
                  {expiringPlans.length > 0 ? (
                    expiringPlans.map((item: any, i) => (
                      <motion.div 
                        key={item.client.uid}
                        initial={{ opacity: 0, x: -20 }}
                        animate={{ opacity: 1, x: 0, transition: { delay: i * 0.1 } }}
                        className="bg-zinc-950 border border-white/5 p-6 rounded-[32px] flex items-center justify-between group hover:border-red-500/30 transition-all"
                      >
                        <div className="flex items-center gap-4">
                          <div className="relative">
                            <div className="w-12 h-12 rounded-2xl overflow-hidden border border-white/10 shadow-xl group-hover:scale-110 transition-transform">
                              <img 
                                src={getAvatarUrl(item.client.email, item.client.gender, item.client.photoURL)} 
                                alt={item.client.displayName} 
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full border-2 border-zinc-950 animate-pulse" />
                          </div>
                          <div>
                            <p className="text-sm font-black text-white group-hover:text-red-500 transition-colors uppercase">{item.client.displayName}</p>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {item.reasons.map((r: any, idx: number) => (
                                <span key={idx} className="text-[9px] font-black uppercase bg-red-500/10 text-red-400 px-2 py-0.5 rounded">
                                  {r.label}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                        <button 
                          onClick={() => {
                            setSelectedClient(item.client);
                            setActiveTab('clients');
                            setClientViewTab('chat');
                          }}
                          className="px-4 py-2 bg-zinc-900 border border-white/5 rounded-xl text-[10px] font-black uppercase text-zinc-500 hover:text-white hover:border-red-500/30 transition-all"
                        >
                          Intervene
                        </button>
                      </motion.div>
                    ))
                  ) : (
                    <div className="bg-zinc-900/30 border border-dashed border-zinc-800 p-8 rounded-[32px] text-center">
                      <CheckCircle className="w-8 h-8 text-zinc-800 mx-auto mb-2 opacity-50" />
                      <p className="text-xs font-black text-zinc-600 uppercase">All athlete programs are locked in.</p>
                    </div>
                  )}
                </div>
              </motion.div>

              {/* Peak Performance (Milestones) */}
              <motion.div variants={bentoItemVariants} className="space-y-6">
                <div className="flex items-center justify-between px-2">
                  <h3 className="text-xl font-black uppercase italic tracking-tighter flex items-center gap-3">
                    <Sparkles className="w-5 h-5 text-yellow-500" />
                    Peak <span className="text-zinc-700">Performance</span>
                  </h3>
                  <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest bg-zinc-900 px-3 py-1 rounded-full">
                    {milestones.length} Spotlights
                  </span>
                </div>
                
                <div className="space-y-3">
                  {milestones.length > 0 ? (
                    milestones.map((item: any, i) => (
                      <motion.div 
                        key={item.client.uid}
                        initial={{ opacity: 0, x: 20 }}
                        animate={{ opacity: 1, x: 0, transition: { delay: i * 0.1 } }}
                        className="bg-zinc-950 border border-white/5 p-6 rounded-[32px] flex items-center justify-between group hover:border-yellow-500/30 transition-all"
                      >
                        <div className="flex items-center gap-4">
                          <div className="relative">
                            <div className="w-12 h-12 rounded-2xl overflow-hidden border border-white/10 shadow-xl group-hover:scale-110 transition-transform">
                              <img 
                                src={getAvatarUrl(item.client.email, item.client.gender, item.client.photoURL)} 
                                alt={item.client.displayName} 
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="absolute -top-1 -right-1 w-4 h-4 bg-yellow-500 rounded-full border-2 border-zinc-950 shadow-lg" />
                          </div>
                          <div>
                            <p className="text-sm font-black text-white group-hover:text-yellow-500 transition-colors uppercase">{item.client.displayName}</p>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {item.achievements.map((a: any, idx: number) => (
                                <span key={idx} className="text-[9px] font-black uppercase bg-yellow-500/10 text-yellow-400 px-2 py-0.5 rounded">
                                  {a.label}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                        <button 
                          onClick={() => {
                            setSelectedClient(item.client);
                            setActiveTab('clients');
                            setClientViewTab('chat');
                          }}
                          className="px-4 py-2 bg-zinc-900 border border-white/5 rounded-xl text-[10px] font-black uppercase text-zinc-500 hover:text-white hover:border-yellow-500/30 transition-all"
                        >
                          Motivate
                        </button>
                      </motion.div>
                    ))
                  ) : (
                    <div className="bg-zinc-900/30 border border-dashed border-zinc-800 p-8 rounded-[32px] text-center">
                      <Activity className="w-8 h-8 text-zinc-800 mx-auto mb-2 opacity-50" />
                      <p className="text-xs font-black text-zinc-600 uppercase">Growth phases currently in progress.</p>
                    </div>
                  )}
                </div>
              </motion.div>

              {/* Programming Leads (No Workouts) */}
              <motion.div variants={bentoItemVariants} className="space-y-6">
                <div className="flex items-center justify-between px-2">
                  <h3 className="text-xl font-black uppercase italic tracking-tighter flex items-center gap-3">
                    <Layout className="w-5 h-5 text-blue-500" />
                    Programming <span className="text-zinc-700">Leads</span>
                  </h3>
                  <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest bg-zinc-900 px-3 py-1 rounded-full">
                    {programmingLeads.length} Awaiting Programs
                  </span>
                </div>
                
                <div className="space-y-3">
                  {programmingLeads.length > 0 ? (
                    programmingLeads.map((item: any, i) => (
                      <motion.div 
                        key={item.client.uid}
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0, transition: { delay: i * 0.1 } }}
                        className="bg-zinc-950 border border-white/5 p-6 rounded-[32px] flex items-center justify-between group hover:border-blue-500/30 transition-all"
                      >
                        <div className="flex items-center gap-4">
                          <div className="relative">
                            <div className="w-12 h-12 rounded-2xl overflow-hidden border border-white/10 shadow-xl group-hover:scale-110 transition-transform">
                              <img 
                                src={getAvatarUrl(item.client.email, item.client.gender, item.client.photoURL)} 
                                alt={item.client.displayName} 
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="absolute -top-1 -right-1 w-4 h-4 bg-blue-500 rounded-full border-2 border-zinc-950 shadow-lg" />
                          </div>
                          <div>
                            <p className="text-sm font-black text-white group-hover:text-blue-500 transition-colors uppercase">{item.client.displayName}</p>
                            <p className="text-[9px] font-black uppercase text-zinc-500 mt-1">
                              Joined {item.daysSinceSignup} days ago
                            </p>
                            {(item.client as any).welcomeNudgeSent && (
                              <span className="text-[8px] font-black uppercase bg-blue-500/10 text-blue-400 px-2 py-0.5 rounded mt-1 inline-block">
                                Auto-Nudge Sent
                              </span>
                            )}
                          </div>
                        </div>
                        <button 
                          onClick={() => {
                            setSelectedClient(item.client);
                            setActiveTab('clients');
                            setClientViewTab('program');
                          }}
                          className="px-4 py-2 bg-zinc-900 border border-white/5 rounded-xl text-[10px] font-black uppercase text-zinc-500 hover:text-white hover:border-blue-500/30 transition-all"
                        >
                          Program
                        </button>
                      </motion.div>
                    ))
                  ) : (
                    <div className="bg-zinc-900/30 border border-dashed border-zinc-800 p-8 rounded-[32px] text-center">
                      <Users className="w-8 h-8 text-zinc-800 mx-auto mb-2 opacity-50" />
                      <p className="text-xs font-black text-zinc-600 uppercase">Every client has a protocol.</p>
                    </div>
                  )}
                </div>
              </motion.div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Priority Intelligence Feed */}
              <motion.div variants={bentoItemVariants} className="lg:col-span-2 space-y-8">
                <div className="flex items-center justify-between px-2">
                  <h3 className="text-2xl font-black uppercase italic tracking-tighter flex items-center gap-3">
                    <Sparkles className="w-6 h-6 text-orange-500" />
                    Intelligence <span className="text-zinc-700">Feed</span>
                  </h3>
                  <div className="flex gap-2">
                    <button 
                      onClick={async () => {
                        const unread = feedbacks.filter(f => !f.motivationalMessage && !f.isRead);
                        for (const f of unread) {
                          if (f.id) {
                            await updateDoc(doc(db, 'feedback', f.id), { isRead: true }).catch(console.error);
                            invalidateClientCaches(f.clientId);
                          }
                        }
                        if (unread.length > 0) {
                          const unreadIds = new Set(unread.map(u => u.id));
                          setFeedbacks(prev => prev.map(f => f.id && unreadIds.has(f.id) ? { ...f, isRead: true } : f));
                        }
                      }}
                      className="px-3 py-1 bg-zinc-900 border border-white/5 rounded-full text-[10px] font-black uppercase tracking-widest text-zinc-500 hover:text-white transition-colors"
                    >
                      Dismiss All
                    </button>
                    <button
                      onClick={() => Promise.all([fetchRecentFeedbacks(), fetchRecentMessages()])}
                      disabled={feedbacksLoading || messagesLoading}
                      className="px-3 py-1 bg-zinc-900 border border-white/5 rounded-full text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-white transition-colors flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {(feedbacksLoading || messagesLoading) ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCcw className="w-3 h-3" />}
                      Refresh
                    </button>
                  </div>
                </div>

                {(feedbacksError || messagesError) && (
                  <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
                    {feedbacksError || messagesError}
                  </div>
                )}

                <div className="space-y-4">
                  {/* Unread Message Alert */}
                  {messages.some(m => !m.isRead) && (
                    <motion.div 
                      layout
                      initial={{ opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="bg-orange-500/5 border border-orange-500/20 rounded-[32px] p-6 mb-8"
                    >
                      <div className="flex items-center justify-between mb-4 px-2">
                        <h4 className="text-xs font-black text-orange-500 uppercase tracking-widest flex items-center gap-2">
                          <MessageSquare className="w-4 h-4" />
                          Pending Communications
                        </h4>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {messages.filter(m => !m.isRead).slice(0, 4).map(m => {
                          const client = clients.find(c => c.uid === m.senderId);
                          return (
                            <button 
                              key={m.id}
                              onClick={async () => {
                                if (m.id) {
                                  await updateDoc(doc(db, 'messages', m.id), { isRead: true }).catch(console.error);
                                  setMessages(prev => prev.map(msg => msg.id === m.id ? { ...msg, isRead: true } : msg));
                                }
                                setSelectedClient(client || null);
                                setActiveTab('clients');
                                setClientViewTab('chat');
                              }}
                              className="bg-zinc-900 border border-white/5 p-4 rounded-2xl flex items-center gap-4 hover:border-orange-500/50 transition-all group group relative overflow-hidden"
                            >
                              <div className="w-10 h-10 rounded-xl bg-orange-500/10 flex items-center justify-center shrink-0">
                                <img 
                                  src={getAvatarUrl(client?.email || undefined, client?.gender, client?.photoURL)} 
                                  alt={client?.displayName} 
                                  className="w-full h-full object-cover rounded-xl"
                                />
                              </div>
                              <div className="text-left min-w-0">
                                <p className="text-xs font-black text-white group-hover:text-orange-500 transition-colors truncate">{client?.displayName}</p>
                                <p className="text-[10px] text-zinc-500 truncate">{m.text}</p>
                              </div>
                              <ArrowRight className="w-4 h-4 text-orange-500 absolute -right-full group-hover:right-4 transition-all" />
                            </button>
                          );
                        })}
                      </div>
                    </motion.div>
                  )}
                  <div className="grid grid-cols-1 gap-4">
                    {feedbacks.filter(f => !f.motivationalMessage && !f.isRead).slice(0, 12).map((feedback, idx) => {
                      const client = clients.find(c => c.uid === feedback.clientId);
                      return (
                        <motion.div 
                          key={feedback.id} 
                          initial={{ opacity: 0, x: -20 }}
                          animate={{ opacity: 1, x: 0, transition: { delay: idx * 0.05 } }}
                          className="bg-zinc-900/50 border border-white/5 rounded-[32px] p-8 hover:bg-zinc-900 group transition-all shadow-xl shadow-black/20"
                        >
                          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                            <div className="flex items-center gap-6">
                              <div className="relative">
                                <div className="w-16 h-16 rounded-[24px] overflow-hidden border-2 border-white/5 shadow-2xl">
                                  <img 
                                    src={getAvatarUrl(client?.email || undefined, client?.gender, client?.photoURL)} 
                                    alt={client?.displayName} 
                                    className="w-full h-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                </div>
                                <div className={cn(
                                  "absolute -bottom-2 -right-2 p-1.5 rounded-xl border-2 border-zinc-900 shadow-xl",
                                  feedback.completionStatus ? "bg-green-500" : "bg-red-500"
                                )}>
                                  {feedback.completionStatus ? <Check className="w-3 h-3 text-white" /> : <X className="w-3 h-3 text-white" />}
                                </div>
                              </div>
                              <div>
                                <h4 className="text-xl font-black text-white group-hover:text-orange-500 transition-colors leading-none mb-1">
                                  {client?.displayName || 'Unknown Athlete'}
                                </h4>
                                <div className="flex items-center gap-3">
                                  <p className="text-zinc-500 text-[10px] font-black uppercase tracking-widest bg-white/5 px-2 py-0.5 rounded">
                                    Week {feedback.weekNumber} • Day {feedback.dayNumber}
                                  </p>
                                  <p className="text-zinc-600 text-[10px] font-bold">
                                    {feedback.createdAt ? format(feedback.createdAt.toDate(), 'h:mm a') : 'Just now'}
                                  </p>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                               <button 
                                 onClick={() => setSelectedFeedbackForDetails(feedback)}
                                 className="px-6 py-2.5 bg-zinc-800 text-white rounded-2xl font-black text-[10px] uppercase tracking-widest hover:border-orange-500/50 border border-transparent transition-all flex items-center gap-2"
                               >
                                 <FileSearch className="w-3.5 h-3.5 text-orange-500" />
                                 Track Performance
                               </button>
                               <button 
                                 onClick={async () => {
                                   if (feedback.id) {
                                     await updateDoc(doc(db, 'feedback', feedback.id), { isRead: true }).catch(console.error);
                                     setFeedbacks(prev => prev.map(f => f.id === feedback.id ? { ...f, isRead: true } : f));
                                   }
                                   setSelectedClient(client || null);
                                   setActiveTab('clients');
                                   setClientViewTab('chat');
                                 }}
                                 className="px-6 py-2.5 bg-orange-500 text-white rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20"
                               >
                                 Respond
                               </button>
                               <button 
                                 onClick={async () => {
                                   if (feedback.id) {
                                     await updateDoc(doc(db, 'feedback', feedback.id), { isRead: true }).catch(console.error);
                                     setFeedbacks(prev => prev.map(f => f.id === feedback.id ? { ...f, isRead: true } : f));
                                   }
                                   setSelectedClient(client || null);
                                   setActiveTab('clients');
                                   setClientViewTab('dashboard');
                                 }}
                                 className="px-6 py-2.5 bg-zinc-800 text-white rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-zinc-700 transition-all"
                               >
                                 Analysis
                               </button>
                               <button 
                                 onClick={async () => {
                                   if (feedback.id) {
                                     await updateDoc(doc(db, 'feedback', feedback.id), { isRead: true }).catch(console.error);
                                     setFeedbacks(prev => prev.map(f => f.id === feedback.id ? { ...f, isRead: true } : f));
                                   }
                                 }}
                                 className="p-2.5 bg-zinc-950 border border-white/5 text-zinc-500 rounded-2xl hover:text-white hover:border-zinc-700 transition-all"
                                 title="Mark as seen"
                               >
                                 <CheckCircle className="w-4 h-4" />
                               </button>
                            </div>
                          </div>
                          
                          {feedback.clientNote && (
                            <div className="mt-8 relative">
                               <div className="absolute left-0 top-0 bottom-0 w-1 bg-orange-500 rounded-full" />
                               <p className="text-sm text-zinc-400 pl-6 italic font-serif py-1">
                                 "{feedback.clientNote}"
                               </p>
                            </div>
                          )}
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              </motion.div>

              {/* Sidebar Logic Panel */}
              <motion.div variants={bentoItemVariants} className="space-y-8">
                <div className="bg-orange-500 rounded-[48px] p-10 text-white shadow-2xl shadow-orange-500/30 relative overflow-hidden group">
                  <div className="absolute top-0 right-0 p-8 opacity-5 group-hover:opacity-10 transition-opacity">
                    <Target className="w-48 h-48" />
                  </div>
                  <div className="relative z-10 space-y-8">
                    <div>
                      <h3 className="text-3xl font-black uppercase tracking-tighter leading-none mb-2">Impact Goal</h3>
                      <p className="text-orange-100 font-medium">Daily response target for athletes.</p>
                    </div>
                    
                    <div className="space-y-4">
                      <div className="flex justify-between items-end">
                        <span className="text-[10px] font-black uppercase tracking-widest opacity-70">Progress</span>
                        <span className="text-5xl font-black italic">3<span className="text-2xl opacity-50">/10</span></span>
                      </div>
                      <div className="w-full h-3 bg-black/10 rounded-full overflow-hidden backdrop-blur-sm">
                        <motion.div 
                          initial={{ width: 0 }}
                          animate={{ width: '30%' }}
                          className="h-full bg-white shadow-[0_0_15px_rgba(255,255,255,0.5)]" 
                        />
                      </div>
                      <p className="text-[10px] font-black uppercase tracking-widest opacity-60">7 athletes waiting for direction</p>
                    </div>
                  </div>
                </div>

                <div className="bg-zinc-900/50 border border-white/5 rounded-[40px] p-8 space-y-8">
                  <h4 className="text-xs font-black uppercase tracking-widest text-zinc-500 border-b border-white/5 pb-4">Athletes in Stagnation</h4>
                  <div className="space-y-4">
                    {clients.filter(c => {
                      if (!c.lastLogin) return true;
                      const lastLoginDate = c.lastLogin.toDate ? c.lastLogin.toDate() : new Date(c.lastLogin);
                      return differenceInDays(new Date(), lastLoginDate) > 3;
                    }).slice(0, 5).map(c => (
                      <div key={c.uid} className="flex items-center justify-between group">
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 rounded-xl overflow-hidden border border-white/5 grayscale group-hover:grayscale-0 transition-all shadow-xl">
                            <img 
                              src={getAvatarUrl(c.email || undefined, c.gender, c.photoURL)} 
                              alt={c.displayName} 
                              className="w-full h-full object-cover"
                              referrerPolicy="no-referrer"
                            />
                          </div>
                          <div>
                            <p className="text-xs font-black text-white group-hover:text-orange-500 transition-colors uppercase">{c.displayName}</p>
                            <p className="text-[9px] font-black text-red-500 uppercase flex items-center gap-1">
                              <Clock className="w-2.5 h-2.5" />
                              {c.lastLogin ? format(c.lastLogin.toDate ? c.lastLogin.toDate() : new Date(c.lastLogin), 'MMM d') : 'Never'}
                            </p>
                          </div>
                        </div>
                        <button 
                          onClick={() => {
                            setSelectedClient(c);
                            setActiveTab('clients');
                            setClientViewTab('chat');
                          }}
                          className="p-3 bg-zinc-950 rounded-2xl border border-white/5 hover:border-orange-500/50 text-orange-500 transition-all"
                        >
                           <Send className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </motion.div>
            </div>

            {/* Google Sheets Sync System */}
            <div className="pt-6">
              <GoogleSheetsSyncWidget showToast={showToast} />
            </div>
          </motion.div>
        )}

        {activeTab === 'clients' && (
          <motion.div
            key="clients"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="grid grid-cols-1 md:grid-cols-4 gap-6"
          >
            <div className="md:col-span-1 space-y-4">
              <button
                onClick={() => {
                  setNewClientForm({ displayName: '', email: '', clientType: 'fitness', programGoals: '' });
                  setShowAddClientModal(true);
                }}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-lg shadow-orange-500/20 active:scale-98"
              >
                <UserPlus className="w-4 h-4" />
                + Add & Invite Client
              </button>

              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                  <input
                    type="text"
                    placeholder="Search clients..."
                    value={clientSearch}
                    onChange={(e) => setClientSearch(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-xl py-2 pl-10 pr-4 focus:outline-none focus:ring-2 focus:ring-orange-500/50 transition-all text-sm"
                  />
                </div>
                <button
                  onClick={() => fetchClientsPage(true)}
                  disabled={loading}
                  className="p-2.5 bg-zinc-900 border border-zinc-800 hover:border-orange-500/40 rounded-xl text-zinc-400 hover:text-white transition-all disabled:opacity-50"
                  title="Refresh athlete roster"
                >
                  <RefreshCcw className={cn("w-4 h-4", loading && "animate-spin")} />
                </button>
              </div>

              {clientsError && (
                <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-semibold px-3 py-2 rounded-xl flex items-center justify-between gap-2">
                  <span className="truncate">{clientsError}</span>
                  <button onClick={() => fetchClientsPage(true)} className="underline text-[10px] font-black uppercase shrink-0">Retry</button>
                </div>
              )}

              {/* Status Tabs */}
              <div className="grid grid-cols-3 gap-1 bg-zinc-950 p-1 rounded-xl border border-zinc-800/80">
                <button
                  onClick={() => setClientStatusTab('active')}
                  className={cn(
                    "py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all text-center",
                    clientStatusTab === 'active' ? "bg-orange-500 text-white" : "text-zinc-400 hover:text-white"
                  )}
                >
                  Active ({activeClientsCount})
                </button>
                <button
                  onClick={() => setClientStatusTab('inactive')}
                  className={cn(
                    "py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all text-center",
                    clientStatusTab === 'inactive' ? "bg-orange-500 text-white" : "text-zinc-400 hover:text-white"
                  )}
                >
                  Inactive ({inactiveClientsCount})
                </button>
                <button
                  onClick={() => setClientStatusTab('all')}
                  className={cn(
                    "py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all text-center",
                    clientStatusTab === 'all' ? "bg-orange-500 text-white" : "text-zinc-400 hover:text-white"
                  )}
                >
                  All ({clients.length})
                </button>
              </div>
              
              <div className="space-y-2 max-h-[calc(100vh-25rem)] overflow-y-auto custom-scrollbar pr-2">
                {filteredClientsList.map((client) => {
                  const isActive = (client.status || 'active') === 'active';
                  return (
                    <button
                      key={client.uid}
                      onClick={() => setSelectedClient(client)}
                      className={cn(
                        "w-full flex items-center justify-between p-4 rounded-xl border transition-all text-left relative overflow-hidden",
                        selectedClient?.uid === client.uid 
                          ? "bg-orange-500/10 border-orange-500/50 text-white" 
                          : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-white"
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <div className="relative">
                          <div className={cn(
                            "w-10 h-10 rounded-full flex items-center justify-center font-bold text-white",
                            isActive ? "bg-zinc-800 text-orange-500" : "bg-zinc-950 text-zinc-600 line-through"
                          )}>
                            {client.displayName?.[0] || 'C'}
                          </div>
                          <span className={cn(
                            "absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border border-zinc-900",
                            isActive ? "bg-emerald-500" : "bg-zinc-600"
                          )} />
                        </div>
                        <div>
                          <div className={cn("font-semibold", !isActive && "text-zinc-500")}>
                            {client.displayName}
                            {!isActive && <span className="ml-1.5 text-[9px] uppercase tracking-normal bg-zinc-800 text-zinc-500 px-1 py-0.2 rounded font-black pr-1">Inactive</span>}
                          </div>
                          <div className="text-xs opacity-60 truncate max-w-[120px]">{client.email}</div>
                          {client.clientType && (
                            <div className={cn(
                              "inline-block text-[9px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded border mt-1",
                              client.clientType === 'fitness' && "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
                              client.clientType === 'knee_injury' && "bg-sky-500/10 text-sky-400 border-sky-500/20",
                              client.clientType === 'back_injury' && "bg-rose-500/10 text-rose-400 border-rose-500/20",
                              client.clientType === 'shoulder_injury' && "bg-purple-500/10 text-purple-400 border-purple-500/20"
                            )}>
                              {client.clientType.replace('_', ' ')}
                            </div>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 opacity-40" />
                    </button>
                  );
                })}
                {loading && clients.length === 0 ? (
                  <div className="flex items-center justify-center py-8 gap-2 text-zinc-500 text-xs">
                    <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
                    Loading athletes...
                  </div>
                ) : filteredClientsList.length === 0 ? (
                  <p className="text-zinc-600 text-xs text-center py-8">No clients match this criteria.</p>
                ) : null}
              </div>

              {hasMoreClients && (
                <button
                  onClick={() => fetchClientsPage(false)}
                  disabled={loadingMoreClients}
                  className="w-full py-2.5 px-4 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  {loadingMoreClients ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  {loadingMoreClients ? 'Loading More...' : 'Load More Athletes'}
                </button>
              )}
            </div>

            <div className="md:col-span-3 space-y-6">
              {selectedClient ? (
                <div className="space-y-6">
                  <div className="flex items-center justify-between bg-zinc-900 p-4 rounded-2xl border border-zinc-800">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 rounded-full bg-orange-500 flex items-center justify-center font-bold text-white text-xl">
                        {selectedClient.displayName?.[0] || 'C'}
                      </div>
                      <div>
                        <h3 className="text-xl font-bold">{selectedClient.displayName}</h3>
                        <p className="text-zinc-500 text-sm">{selectedClient.email}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        onClick={async () => {
                          const currentStatus = selectedClient.status || 'active';
                          const newStatus = currentStatus === 'active' ? 'inactive' : 'active';
                          try {
                            await updateDoc(doc(db, 'users', selectedClient.uid), { status: newStatus });
                            setSelectedClient(prev => prev && prev.uid === selectedClient.uid ? { ...prev, status: newStatus } : prev);
                            setClients(prev => prev.map(c => c.uid === selectedClient.uid ? { ...c, status: newStatus } : c));
                            showToast(`${selectedClient.displayName} is now marked as ${newStatus}!`, 'success');
                          } catch (e) {
                            showToast("Failed to update status", "error");
                          }
                        }}
                        className={cn(
                          "flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-black uppercase tracking-wider transition-all",
                          (selectedClient.status || 'active') === 'active' 
                            ? "bg-emerald-500/15 border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/25" 
                            : "bg-zinc-800 border-zinc-700 text-zinc-400 hover:bg-zinc-750"
                        )}
                        title="Click to toggle active status"
                      >
                        <span className={cn(
                          "w-2 h-2 rounded-full",
                          (selectedClient.status || 'active') === 'active' ? "bg-emerald-500" : "bg-zinc-500"
                        )} />
                        {(selectedClient.status || 'active') === 'active' ? 'Active Athlete' : 'Inactive'}
                      </button>

                      {onEnterPreview && (
                        <button
                          onClick={() => onEnterPreview(selectedClient.uid)}
                          className="flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-orange-500/10 text-zinc-400 hover:text-orange-500 rounded-xl border border-zinc-800 hover:border-orange-500/50 transition-all text-xs font-bold uppercase tracking-wider"
                        >
                          <ExternalLink className="w-4 h-4" />
                          View Live Dashboard
                        </button>
                      )}

                      <button
                        onClick={() => {
                          setEditingClientEmail(selectedClient.email || '');
                          setInviteClientModal(selectedClient);
                        }}
                        className="flex items-center gap-2 px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-xl shadow-lg shadow-orange-500/20 transition-all text-xs font-black uppercase tracking-wider active:scale-95"
                        title="Send invite link or manage login credentials for this client"
                      >
                        <Mail className="w-4 h-4" />
                        Invite / Access Link
                      </button>
                      <div className="flex bg-zinc-950 p-1 rounded-xl border border-zinc-800">
                      <button
                        onClick={() => setClientViewTab('program')}
                        className={cn(
                          "px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-all",
                          clientViewTab === 'program' ? "bg-orange-500 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Program
                      </button>
                      <button
                        onClick={() => setClientViewTab('nutrition')}
                        className={cn(
                          "px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-all",
                          clientViewTab === 'nutrition' ? "bg-orange-500 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Nutrition
                      </button>
                      <button
                        onClick={() => setClientViewTab('dashboard')}
                        className={cn(
                          "px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-all",
                          clientViewTab === 'dashboard' ? "bg-orange-500 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Dashboard
                      </button>
                      <button
                        onClick={() => setClientViewTab('chat')}
                        className={cn(
                          "px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-all",
                          clientViewTab === 'chat' ? "bg-orange-500 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Chat
                      </button>
                      <button
                        onClick={() => setClientViewTab('goals' as any)}
                        className={cn(
                          "px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-all",
                          clientViewTab === ('goals' as any) ? "bg-orange-500 text-white" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Goals
                      </button>
                    </div>
                  </div>
                </div>

                <AnimatePresence mode="wait">
                    {clientViewTab === 'program' && (
                      <motion.div
                        key="program"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        className="grid grid-cols-1 lg:grid-cols-3 gap-6"
                      >
                        <div className="lg:col-span-2 space-y-6">
                          <ClientDetailsEditor
                            client={selectedClient}
                            showToast={showToast}
                            onClientUpdated={(updated) => {
                              setSelectedClient(updated);
                              setClients(prev => prev.map(c => c.uid === updated.uid ? updated : c));
                            }}
                          />
                          <WorkoutManager
                            client={selectedClient}
                            clients={clients}
                            showToast={showToast}
                            confirmAction={confirmAction}
                            onWorkoutMutated={() => setWorkoutRefreshKey(k => k + 1)}
                          />
                          <ClientUpcomingWorkouts client={selectedClient} refreshKey={workoutRefreshKey} />
                          <ClientHistory client={selectedClient} />
                        </div>
                        <div className="lg:col-span-1">
                          <div className="sticky top-6 h-[600px]">
                            <Chat currentUser={{ uid: user.uid, role: profile.role }} otherUser={selectedClient} />
                          </div>
                        </div>
                      </motion.div>
                    )}

                    {clientViewTab === 'nutrition' && (
                      <motion.div
                        key="nutrition"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                      >
                        <NutritionManager client={selectedClient} showToast={showToast} />
                      </motion.div>
                    )}

                    {clientViewTab === 'dashboard' && (
                      <motion.div
                        key="dashboard"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                      >
                        <ClientDashboardView client={selectedClient} />
                      </motion.div>
                    )}

                    {clientViewTab === 'chat' && (
                      <motion.div
                        key="chat"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        className="h-[700px]"
                      >
                        <Chat currentUser={{ uid: user.uid, role: profile.role }} otherUser={selectedClient} />
                      </motion.div>
                    )}

                    {clientViewTab === ('goals' as any) && (
                      <motion.div
                        key="goals"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                      >
                        <GoalsManager 
                          client={selectedClient} 
                          habits={clientHabits} 
                          goals={clientGoals} 
                          logs={clientHabitLogs}
                          onMutated={loadClientHabitsAndGoals}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Overview Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-zinc-900 border border-zinc-800/80 p-6 rounded-2xl flex items-center gap-4">
                      <div className="w-12 h-12 bg-orange-500/10 rounded-full flex items-center justify-center">
                        <Users className="w-6 h-6 text-orange-500" />
                      </div>
                      <div>
                        <div className="text-2xl font-black">{activeClientsCount}</div>
                        <div className="text-zinc-500 text-xs font-bold uppercase tracking-wider">Active Athletes</div>
                      </div>
                    </div>
                    
                    <div className="bg-zinc-900 border border-zinc-800/80 p-6 rounded-2xl flex items-center gap-4">
                      <div className="w-12 h-12 bg-zinc-850 rounded-full flex items-center justify-center">
                        <Users className="w-6 h-6 text-zinc-500" />
                      </div>
                      <div>
                        <div className="text-2xl font-black text-zinc-400">{inactiveClientsCount}</div>
                        <div className="text-zinc-500 text-xs font-bold uppercase tracking-wider">Inactive Athletes</div>
                      </div>
                    </div>

                    <div className="bg-zinc-900 border border-zinc-800/80 p-6 rounded-2xl flex items-center gap-4">
                      <div className="w-12 h-12 bg-emerald-500/10 rounded-full flex items-center justify-center">
                        <Flame className="w-6 h-6 text-emerald-500" />
                      </div>
                      <div>
                        <div className="text-2xl font-black text-emerald-400">
                          {Math.max(...activeClients.map(c => c.streak || 0), 0)} Days
                        </div>
                        <div className="text-zinc-500 text-xs font-bold uppercase tracking-wider">Peak Streak</div>
                      </div>
                    </div>

                    <div className="bg-zinc-900 border border-zinc-800/80 p-6 rounded-2xl flex items-center gap-4">
                      <div className="w-12 h-12 bg-blue-500/10 rounded-full flex items-center justify-center">
                        <Calendar className="w-6 h-6 text-blue-500" />
                      </div>
                      <div>
                        <div className="text-2xl font-black text-blue-400">
                          {athleteIntelligence.filter(a => a.adherenceRate >= 80).length} Athletes
                        </div>
                        <div className="text-zinc-500 text-xs font-bold uppercase tracking-wider">Consistent (&gt;80%)</div>
                      </div>
                    </div>
                  </div>

                  {/* Highlights Grid */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Breakthroughs & Personal Record Updates */}
                    <div className="lg:col-span-1 bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-orange-400 animate-pulse" />
                        <h4 className="font-bold text-sm uppercase tracking-wider">Breakthroughs & PBs</h4>
                      </div>
                      <p className="text-zinc-500 text-xs leading-relaxed">System logs tracking active athletes pushing load boundaries or labeling achievements in logs.</p>
                      
                      <div className="space-y-3 max-h-[350px] overflow-y-auto custom-scrollbar pr-1">
                        {athleteIntelligence.flatMap(a => 
                          a.personalBests.map((pb, idx) => ({
                            clientName: a.client.displayName,
                            ...pb,
                            id: `${a.client.uid}-${idx}`
                          }))
                        ).sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, 8).map((pb) => (
                          <div key={pb.id} className="bg-zinc-950 p-3 rounded-xl border border-zinc-850 space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-orange-450">{pb.clientName}</span>
                              <span className="text-[9px] bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-500 font-bold uppercase tracking-wide">{pb.workout}</span>
                            </div>
                            <p className="text-xs text-zinc-300 italic font-medium leading-relaxed">"{pb.note}"</p>
                          </div>
                        ))}
                        {athleteIntelligence.every(a => a.personalBests.length === 0) && (
                          <div className="text-center py-12 text-zinc-650 text-xs bg-zinc-950 rounded-xl border border-zinc-850">
                            No PBs logged recently. Athlete feedback containing 'PR' or 'PB' alerts here.
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Routine Adherence Tracker */}
                    <div className="lg:col-span-2 bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Activity className="w-5 h-5 text-orange-500" />
                          <h4 className="font-bold text-sm uppercase tracking-wider">Routine Adherence Tracker</h4>
                        </div>
                        <span className="text-[10px] text-zinc-500 uppercase tracking-widest font-bold">Consistency</span>
                      </div>
                      <p className="text-zinc-500 text-xs leading-relaxed">Workout fidelity based on logged user reviews. Send instant exercise or goal reminder triggers below.</p>

                      <div className="space-y-3 max-h-[350px] overflow-y-auto custom-scrollbar pr-1">
                        {athleteIntelligence.map(({ client, adherenceRate, totalAssigned, completedWorkouts, status, streak, activeGoalsCount }) => (
                          <div key={client.uid} className="bg-zinc-950 p-4 rounded-xl border border-zinc-850 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-white text-sm">{client.displayName}</span>
                                {streak > 0 && <span className="text-[10px] bg-orange-500/10 text-orange-400 px-2.5 py-0.5 rounded-full font-bold">🔥 {streak} Streak</span>}
                              </div>
                              <div className="flex items-center gap-3 text-xs text-zinc-500">
                                <span>Adherence: {completedWorkouts} / {totalAssigned} workouts</span>
                                <span>•</span>
                                <span>Goals In-Progress: {activeGoalsCount}</span>
                              </div>
                            </div>

                            <div className="flex items-center gap-4">
                              <div className="text-right space-y-1">
                                <span className={cn(
                                  "text-[10px] font-bold px-2 py-0.5 rounded-full",
                                  status === 'Elite' ? "bg-emerald-500/10 text-emerald-400" : status === 'Good' ? "bg-yellow-500/10 text-yellow-400" : "bg-rose-500/10 text-rose-450"
                                )}>
                                  {status === 'Elite' ? 'Elite Track' : status === 'Good' ? 'Steady Track' : 'Needs Stimulus'}
                                </span>
                                <div className="flex items-center gap-2">
                                  <div className="w-20 bg-zinc-850 h-1 rounded-full overflow-hidden">
                                    <div 
                                      className={cn(
                                        "h-full rounded-full transition-all",
                                        status === 'Elite' ? "bg-emerald-500" : status === 'Good' ? "bg-yellow-500" : "bg-rose-500"
                                      )}
                                      style={{ width: `${adherenceRate}%` }}
                                    />
                                  </div>
                                  <span className="text-xs font-black text-zinc-300">{adherenceRate}%</span>
                                </div>
                              </div>

                              <button
                                onClick={() => sendScheduledExercisesReminder(client)}
                                className="px-3 py-2 bg-orange-600 hover:bg-orange-500 rounded-lg text-[10px] font-black uppercase tracking-wider text-white transition-all flex items-center gap-1.5"
                                title="Send reminder about custom routines and active goals"
                              >
                                <Send className="w-3 h-3" />
                                Nudge
                              </button>
                            </div>
                          </div>
                        ))}
                        {athleteIntelligence.length === 0 && (
                          <div className="text-center py-12 text-zinc-650 text-xs">
                            No active athletes registered under management.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {activeTab === 'calendar' && (
          <motion.div
            key="calendar"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
          >
            <CalendarView clients={clients} showToast={showToast} confirmAction={confirmAction} />
          </motion.div>
        )}

        {activeTab === 'broadcast' && (
          <motion.div
            key="broadcast"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="max-w-4xl mx-auto"
          >
            <RemindersView clients={clients} showToast={showToast} currentUser={user} />
          </motion.div>
        )}

        {activeTab === 'templates' && (
          <motion.div
            key="templates"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
          >
            <TemplatesView clients={clients} showToast={showToast} confirmAction={confirmAction} profile={profile} />
          </motion.div>
        )}

        {activeTab === 'tracker' && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-8"
          >
            <div className="flex items-center justify-between">
               <h3 className="text-3xl font-black uppercase italic tracking-tighter flex items-center gap-3">
                 <Activity className="w-8 h-8 text-orange-500" />
                 Athlete <span className="text-zinc-700">Consistency Flow</span>
               </h3>
            </div>

            <div className="grid grid-cols-1 gap-6">
              {/* Feedback History Timeline */}
              <div className="w-full">
                <div className="bg-zinc-900 border border-white/5 rounded-[48px] overflow-hidden">
                  <div className="p-10 border-b border-white/5 flex items-center justify-between bg-zinc-950/50">
                    <div className="space-y-1">
                      <h3 className="font-black text-2xl uppercase tracking-tighter">Performance Log</h3>
                      <p className="text-xs text-zinc-500 font-medium uppercase tracking-widest">Recent Athlete Output</p>
                    </div>
                    <button
                      onClick={fetchRecentFeedbacks}
                      disabled={feedbacksLoading}
                      className="px-4 py-2 bg-zinc-900 hover:bg-zinc-800 border border-white/10 rounded-xl text-[10px] font-black uppercase tracking-widest text-zinc-300 flex items-center gap-2 transition-all disabled:opacity-50"
                    >
                      {feedbacksLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />}
                      Refresh Log
                    </button>
                  </div>
                  {feedbacksError && (
                    <div className="mx-10 mt-6 bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
                      {feedbacksError}
                    </div>
                  )}
                  
                  <div className="divide-y divide-white/5 bg-zinc-900/30">
                    {feedbacks.length > 0 ? (
                      feedbacks.map((fb) => {
                        const client = clients.find(c => c.uid === fb.clientId);
                        return (
                          <div key={fb.id} className="p-10 flex flex-col md:flex-row md:items-center justify-between hover:bg-zinc-800/30 transition-all group">
                            <div className="flex gap-8">
                              <div className={cn(
                                "p-5 rounded-[24px] shadow-2xl transition-transform group-hover:scale-110",
                                fb.completionStatus ? "bg-green-500/10 text-green-500" : "bg-red-500/10 text-red-500"
                              )}>
                                {fb.completionStatus ? <CheckCircle className="w-8 h-8" /> : <Activity className="w-8 h-8" />}
                              </div>
                              <div className="space-y-3">
                                <div className="flex items-center gap-4">
                                  <div className="font-black text-2xl group-hover:text-orange-500 transition-colors">{client?.displayName || 'Unknown Athlete'}</div>
                                  <div className={cn(
                                    "px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.2em]",
                                    fb.completionStatus ? "bg-green-500/10 text-green-500" : "bg-red-500/10 text-red-500"
                                  )}>
                                    {fb.completionStatus ? 'Peak Performance' : 'Resistance Identified'}
                                  </div>
                                </div>
                                <div className="text-zinc-500 font-black text-[10px] uppercase tracking-widest flex items-center gap-2">
                                  <Layout className="w-3.5 h-3.5" />
                                  Cycle Week {fb.weekNumber} • Day {fb.dayNumber}
                                </div>
                                {fb.clientNote && (
                                  <div className="bg-zinc-950/80 p-5 rounded-[24px] border border-white/5 text-sm italic text-zinc-400 font-serif max-w-xl">
                                    "{fb.clientNote}"
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="mt-6 md:mt-0 flex flex-col items-end gap-4">
                              <div className="text-[10px] font-black text-zinc-600 uppercase tracking-widest flex items-center gap-2 bg-zinc-950 px-3 py-1 rounded-lg">
                                <Clock className="w-3 h-3" />
                                {fb.createdAt?.toDate ? format(fb.createdAt.toDate(), 'MMM d, h:mm a') : 'Live Now'}
                              </div>
                              <div className="flex gap-2">
                                <button 
                                  onClick={() => setSelectedFeedbackForDetails(fb)}
                                  className="px-6 py-2 bg-zinc-800 text-white rounded-xl font-black text-[10px] uppercase tracking-widest hover:border-orange-500/50 border border-transparent transition-all flex items-center gap-2"
                                >
                                  <FileSearch className="w-3.5 h-3.5 text-orange-500" />
                                  Performance
                                </button>
                                <button 
                                  onClick={() => {
                                    setSelectedClient(client || null);
                                    setActiveTab('clients');
                                    setClientViewTab('chat');
                                  }}
                                  className="px-6 py-2 bg-white text-black rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-orange-500 hover:text-white transition-all shadow-xl shadow-black/50"
                                >
                                  Brief Athlete
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="p-24 text-center">
                        <Activity className="w-16 h-16 text-zinc-800 mx-auto mb-6 animate-pulse" />
                        <p className="text-zinc-500 font-black uppercase tracking-widest italic">Scanning for athlete activity...</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {activeTab === 'pulse' && (
          <motion.div
            key="pulse"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            className="space-y-8"
          >
            <div className="bg-zinc-900 border border-white/5 rounded-[40px] p-8 md:p-12 relative overflow-hidden shadow-2xl">
              <div className="absolute top-0 right-0 p-8 opacity-[0.02] pointer-events-none">
                <Activity className="w-64 h-64 text-orange-500 animate-pulse" />
              </div>

              <div className="relative z-10 flex flex-col md:flex-row md:items-end justify-between gap-6">
                <div className="max-w-3xl">
                  <div className="flex items-center gap-2.5 mb-4">
                    <span className="p-2.5 bg-orange-500/10 text-orange-500 rounded-2xl">
                      <Activity className="w-5 h-5 text-orange-500 animate-pulse" />
                    </span>
                    <span className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Athlete Intelligence Core</span>
                  </div>
                  <h1 className="text-3xl md:text-5xl font-black italic tracking-tighter text-white uppercase leading-none">Weekly Pulse</h1>
                  <p className="text-sm md:text-base text-zinc-400 mt-4 leading-relaxed font-semibold">
                    Review how your athletes are progressing, moving, or recovering this week. Touch base with athletes who gave lower program ratings to optimize their compliance and trust.
                  </p>
                </div>
                <button
                  onClick={loadWeeklyCheckInsOnly}
                  disabled={insightsLoading}
                  className="px-5 py-3 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white rounded-2xl text-xs font-black uppercase tracking-widest flex items-center gap-2 shrink-0 shadow-lg shadow-orange-500/20"
                >
                  {insightsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCcw className="w-4 h-4" />}
                  Refresh Pulse
                </button>
              </div>
              {insightsError && (
                <div className="mt-6 bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
                  {insightsError}
                </div>
              )}
            </div>

            <PulseGrid
              clients={clients}
              weeklyCheckIns={weeklyCheckIns}
              onMessageClient={(uid) => {
                const foundClient = clients.find(c => c.uid === uid);
                if (foundClient) {
                  setSelectedClient(foundClient);
                  setActiveTab('clients');
                  setClientViewTab('chat');
                }
              }}
              onProgramClient={(uid) => {
                const foundClient = clients.find(c => c.uid === uid);
                if (foundClient) {
                  setSelectedClient(foundClient);
                  setActiveTab('clients');
                  setClientViewTab('program');
                }
              }}
            />
          </motion.div>
        )}

        {activeTab === 'settings' && (
          <motion.div
            key="settings"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
          >
            <AdminProfileSection user={user} profile={profile} showToast={showToast} />
            <IntegrationSection showToast={showToast} />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className={cn(
              "fixed bottom-8 left-1/2 -translate-x-1/2 z-[200] px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border",
              toast.type === 'success' ? "bg-zinc-900 border-green-500/50 text-green-500" : "bg-zinc-900 border-red-500/50 text-red-500"
            )}
          >
            {toast.type === 'success' ? <CheckCircle className="w-5 h-5" /> : <Activity className="w-5 h-5" />}
            <span className="font-bold">{toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirmation Modal */}
      <AnimatePresence>
        {confirmModal && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setConfirmModal(null)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl p-8 space-y-6"
            >
              <div className="space-y-2">
                <h3 className="text-2xl font-bold">{confirmModal.title}</h3>
                <p className="text-zinc-400">{confirmModal.message}</p>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setConfirmModal(null)}
                  className="flex-1 py-4 px-6 border border-zinc-800 rounded-2xl font-bold text-zinc-400 hover:bg-zinc-800 transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    confirmModal.onConfirm();
                    setConfirmModal(null);
                  }}
                  className="flex-1 bg-red-500 text-white font-bold py-4 px-6 rounded-2xl hover:bg-red-600 transition-all shadow-lg shadow-red-500/20"
                >
                  Confirm
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {selectedFeedbackForDetails && (
          <FeedbackDetailModal 
            feedback={selectedFeedbackForDetails} 
            workout={allWorkouts.find(w => w.id === selectedFeedbackForDetails.workoutId)}
            onClose={() => setSelectedFeedbackForDetails(null)} 
          />
        )}
      </AnimatePresence>

      {/* Client Invite & Credentials Manager Modal */}
      <AnimatePresence>
        {inviteClientModal && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setInviteClientModal(null)}
              className="absolute inset-0 bg-black/80 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="relative w-full max-w-xl bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            >
              {/* Header */}
              <div className="p-6 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/60">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-orange-500 to-amber-500 flex items-center justify-center font-bold text-white text-xl shadow-lg shadow-orange-500/20">
                    {inviteClientModal.displayName?.[0] || 'C'}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-bold text-white">{inviteClientModal.displayName}</h3>
                      <span className="text-[10px] font-black uppercase tracking-wider bg-orange-500/10 text-orange-400 border border-orange-500/20 px-2 py-0.5 rounded-full">
                        Client Access
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 font-mono">{inviteClientModal.email}</p>
                  </div>
                </div>
                <button
                  onClick={() => setInviteClientModal(null)}
                  className="w-9 h-9 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-white flex items-center justify-center transition-all"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Body */}
              <div className="p-6 space-y-6 overflow-y-auto custom-scrollbar text-sm">
                
                {/* 1. Direct App Invite Link */}
                <div className="bg-zinc-950 p-4 rounded-2xl border border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                      <Link className="w-4 h-4 text-orange-400" />
                      Direct Client Sign-In Link
                    </label>
                    <span className="text-[10px] text-zinc-500 font-medium">Auto-Links Account Data</span>
                  </div>
                  
                  {(() => {
                    const baseUrl = window.location.origin;
                    const inviteToken = inviteClientModal.inviteToken || inviteClientModal.uid;
                    const inviteUrl = `${baseUrl}/?invite=${inviteToken}&email=${encodeURIComponent(inviteClientModal.email || '')}`;
                    
                    const mailSubject = encodeURIComponent(`Fit with Nik Coaching - App Login Access & Link`);
                    const mailBody = encodeURIComponent(
                      `Hi ${inviteClientModal.displayName || 'Athlete'},\n\nHere is your direct access link to log into your Fit with Nik coaching app:\n\n${inviteUrl}\n\nHow to log in:\n1. Tap the link above or open ${baseUrl}\n2. Tap "Sign In with Google"\n3. Select your email (${inviteClientModal.email})\n\nAll your custom workout programs, nutrition targets, and progress logs will load automatically!\n\nBest regards,\nCoach Nik`
                    );
                    const whatsappMsg = encodeURIComponent(
                      `Hi ${inviteClientModal.displayName || 'Athlete'}! 💪 Here is your direct access link to your Fit with Nik coaching app:\n\n${inviteUrl}\n\nClick the link and tap "Sign In with Google" using your email (${inviteClientModal.email}) to seamlessly access your workouts & nutrition plans!`
                    );

                    return (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2 bg-zinc-900 p-2.5 rounded-xl border border-zinc-800">
                          <input
                            type="text"
                            readOnly
                            value={inviteUrl}
                            className="bg-transparent border-none text-xs font-mono text-orange-400 focus:outline-none flex-1 truncate"
                          />
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(inviteUrl);
                              showToast("Invite link copied to clipboard!", "success");
                            }}
                            className="flex items-center gap-1.5 bg-orange-500 hover:bg-orange-600 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-all shadow-md shadow-orange-500/20 active:scale-95"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Copy Link
                          </button>
                        </div>

                        {/* Quick Sharing Buttons */}
                        <div className="grid grid-cols-2 gap-2">
                          <a
                            href={`mailto:${inviteClientModal.email}?subject=${mailSubject}&body=${mailBody}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 rounded-xl text-xs font-bold text-zinc-200 transition-all hover:text-white"
                          >
                            <Mail className="w-4 h-4 text-orange-400" />
                            Send Email Invite
                          </a>
                          <a
                            href={`https://wa.me/?text=${whatsappMsg}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-xl text-xs font-bold text-emerald-400 transition-all"
                          >
                            <MessageCircle className="w-4 h-4 text-emerald-400" />
                            Send via WhatsApp
                          </a>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* 2. Re-Link Account Credentials / Change Email */}
                <div className="bg-zinc-950 p-4 rounded-2xl border border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                      <Key className="w-4 h-4 text-amber-400" />
                      Re-Link Client Email & Credentials
                    </label>
                    <span className="text-[10px] text-amber-500/90 font-medium">Use if client changed email</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    If your client lost access to their previous email or wants to log in with a new Google account, update their email address below. Their existing workout plans, habit history, and progress records will stay linked to them.
                  </p>
                  
                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="block text-[11px] text-zinc-400 font-bold mb-1 uppercase tracking-wider">
                        Registered Login Email
                      </label>
                      <input
                        type="email"
                        value={editingClientEmail}
                        onChange={(e) => setEditingClientEmail(e.target.value)}
                        placeholder="client@gmail.com"
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/50"
                      />
                    </div>

                    <div className="flex gap-2">
                      <button
                        onClick={async () => {
                          if (!editingClientEmail.trim()) {
                            showToast("Email address cannot be empty", "error");
                            return;
                          }
                          setIsSavingClientCreds(true);
                          try {
                            const newInviteToken = 'INV-' + Math.random().toString(36).substring(2, 8).toUpperCase();
                            await updateDoc(doc(db, 'users', inviteClientModal.uid), {
                              email: editingClientEmail.trim().toLowerCase(),
                              inviteToken: newInviteToken,
                              updatedAt: serverTimestamp()
                            });
                            
                            const updated = {
                              ...inviteClientModal,
                              email: editingClientEmail.trim().toLowerCase(),
                              inviteToken: newInviteToken
                            };
                            setInviteClientModal(updated);
                            setSelectedClient(prev => prev && prev.uid === inviteClientModal.uid ? updated : prev);
                            setClients(prev => prev.map(c => c.uid === inviteClientModal.uid ? updated : c));
                            showToast("Client credentials updated and re-linked successfully!", "success");
                          } catch (e) {
                            showToast("Failed to update client email credentials", "error");
                          } finally {
                            setIsSavingClientCreds(false);
                          }
                        }}
                        disabled={isSavingClientCreds}
                        className="flex-1 flex items-center justify-center gap-2 bg-zinc-800 hover:bg-zinc-750 text-white font-bold py-2.5 px-4 rounded-xl border border-zinc-700 text-xs transition-all disabled:opacity-50"
                      >
                        {isSavingClientCreds ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4 text-orange-400" />}
                        Save Credentials & Re-Link
                      </button>
                    </div>
                  </div>
                </div>

                {/* 3. Ready Instructions snippet for Client */}
                <div className="bg-zinc-950 p-4 rounded-2xl border border-zinc-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-zinc-300 uppercase tracking-wider flex items-center gap-1.5">
                      <Share2 className="w-4 h-4 text-orange-400" />
                      Client Login Guide Snippet
                    </span>
                    <button
                      onClick={() => {
                        const baseUrl = window.location.origin;
                        const text = `Hi ${inviteClientModal.displayName || 'Athlete'},\n\nHere is your step-by-step guide to access the Fit with Nik app smoothly:\n\n1. Open link: ${baseUrl}/?invite=${inviteClientModal.inviteToken || inviteClientModal.uid}\n2. Click "Sign In with Google"\n3. Choose your account: ${inviteClientModal.email}\n\nIf you face any issue, let Coach Nik know! 💪`;
                        navigator.clipboard.writeText(text);
                        showToast("Login guide snippet copied!", "success");
                      }}
                      className="text-xs text-orange-400 hover:text-orange-300 font-bold flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy Instructions
                    </button>
                  </div>
                  <div className="bg-zinc-900/80 p-3 rounded-xl border border-zinc-800/80 text-xs font-mono text-zinc-400 whitespace-pre-wrap leading-relaxed select-all">
                    {`Hi ${inviteClientModal.displayName || 'Athlete'},\n\nHere is your direct login link to access your coaching app:\n${window.location.origin}/?invite=${inviteClientModal.inviteToken || inviteClientModal.uid}\n\n1. Tap the link.\n2. Tap "Sign In with Google".\n3. Select your email (${inviteClientModal.email}).\nYour workout routines and nutrition plans will be ready!`}
                  </div>
                </div>

              </div>

              {/* Footer */}
              <div className="p-4 border-t border-zinc-800 bg-zinc-950/60 flex justify-end">
                <button
                  onClick={() => setInviteClientModal(null)}
                  className="px-5 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-bold transition-all"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Add New Client Modal */}
      <AnimatePresence>
        {showAddClientModal && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAddClientModal(false)}
              className="absolute inset-0 bg-black/80 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl p-6 space-y-6"
            >
              <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-500/20 text-orange-400 flex items-center justify-center font-bold">
                    <UserPlus className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-white">Add & Invite New Client</h3>
                    <p className="text-xs text-zinc-400">Register a client profile & generate login link</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowAddClientModal(false)}
                  className="w-8 h-8 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-400 flex items-center justify-center transition-all"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newClientForm.displayName.trim() || !newClientForm.email.trim()) {
                    showToast("Please provide both full name and email address", "error");
                    return;
                  }
                  
                  try {
                    const tempUid = 'client_' + Math.random().toString(36).substring(2, 10);
                    const inviteToken = 'INV-' + Math.random().toString(36).substring(2, 8).toUpperCase();
                    
                    const newProfile: UserProfile = {
                      uid: tempUid,
                      email: newClientForm.email.trim().toLowerCase(),
                      displayName: newClientForm.displayName.trim(),
                      role: 'client',
                      clientType: newClientForm.clientType,
                      programGoals: newClientForm.programGoals.trim() || 'Custom Fitness Coaching',
                      status: 'active',
                      inviteToken: inviteToken,
                      createdAt: serverTimestamp(),
                      onboardingComplete: false
                    };

                    await setDoc(doc(db, 'users', tempUid), newProfile);
                    setClients(prev => [newProfile, ...prev]);
                    setShowAddClientModal(false);
                    setSelectedClient(newProfile);
                    setEditingClientEmail(newProfile.email);
                    setInviteClientModal(newProfile);
                    showToast(`Client ${newProfile.displayName} registered successfully!`, "success");
                  } catch (err) {
                    showToast("Failed to create new client profile", "error");
                  }
                }}
                className="space-y-4"
              >
                <div>
                  <label className="block text-xs font-bold text-zinc-300 uppercase tracking-wider mb-1">
                    Client Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ankit Ghag"
                    value={newClientForm.displayName}
                    onChange={(e) => setNewClientForm(prev => ({ ...prev, displayName: e.target.value }))}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-300 uppercase tracking-wider mb-1">
                    Client Email Address *
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="e.g. client@gmail.com"
                    value={newClientForm.email}
                    onChange={(e) => setNewClientForm(prev => ({ ...prev, email: e.target.value }))}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-300 uppercase tracking-wider mb-1">
                    Coaching Focus / Program Category
                  </label>
                  <select
                    value={newClientForm.clientType}
                    onChange={(e) => setNewClientForm(prev => ({ ...prev, clientType: e.target.value as ClientType }))}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/50"
                  >
                    <option value="fitness">Fitness & Body Transformation</option>
                    <option value="knee_injury">Knee Injury Rehab</option>
                    <option value="back_injury">Back Injury Rehab</option>
                    <option value="shoulder_injury">Shoulder Injury Rehab</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-300 uppercase tracking-wider mb-1">
                    Program Goals & Target Notes
                  </label>
                  <textarea
                    rows={2}
                    placeholder="e.g. Hypertrophy, fat loss, ACL rehab protocol..."
                    value={newClientForm.programGoals}
                    onChange={(e) => setNewClientForm(prev => ({ ...prev, programGoals: e.target.value }))}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-orange-500/50"
                  />
                </div>

                <div className="pt-2 flex gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddClientModal(false)}
                    className="flex-1 py-3 px-4 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl font-bold text-xs transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-3 px-4 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white rounded-xl font-bold text-xs transition-all shadow-lg shadow-orange-500/20"
                  >
                    Create & Generate Link
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

function FeedbackDetailModal({ feedback, workout, onClose }: { feedback: Feedback, workout: Workout | undefined, onClose: () => void }) {
  const [fetchedWorkout, setFetchedWorkout] = useState<Workout | null>(null);
  const [loadingWorkout, setLoadingWorkout] = useState(false);
  const [workoutError, setWorkoutError] = useState<string | null>(null);

  useEffect(() => {
    if (!feedback) return;
    if (workout) {
      setFetchedWorkout(null);
      setWorkoutError(null);
      return;
    }
    if (!feedback.workoutId || (feedback.exercises && feedback.exercises.length > 0)) {
      return;
    }

    let cancelled = false;
    setLoadingWorkout(true);
    setWorkoutError(null);
    getDoc(doc(db, 'workouts', feedback.workoutId))
      .then((snap) => {
        if (!cancelled && snap.exists()) {
          setFetchedWorkout({ id: snap.id, ...snap.data() } as Workout);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setWorkoutError(getReadableFirestoreError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingWorkout(false);
      });

    return () => {
      cancelled = true;
    };
  }, [feedback, workout]);

  if (!feedback) return null;

  const resolvedWorkout = workout || fetchedWorkout;
  const displayExercises = (feedback.exercises && feedback.exercises.length > 0)
    ? feedback.exercises
    : (resolvedWorkout?.exercises || []);

  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-black/90 backdrop-blur-md"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        className="relative w-full max-w-4xl bg-zinc-950 border border-white/10 rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="p-8 border-b border-white/5 bg-zinc-900/50 flex items-center justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-orange-500 rounded-2xl text-white">
                <CheckCircle className="w-5 h-5" />
              </div>
              <h3 className="text-2xl font-black uppercase tracking-tighter">Workout Results</h3>
            </div>
            <p className="text-zinc-500 text-xs font-black uppercase tracking-widest ml-14">
              Week {feedback.weekNumber} • Day {feedback.dayNumber} • {feedback.createdAt?.toDate ? format(feedback.createdAt.toDate(), 'MMMM d, yyyy') : 'Recent'}
            </p>
          </div>
          <button 
            onClick={onClose}
            className="p-4 bg-zinc-900 border border-white/5 rounded-2xl text-zinc-500 hover:text-white transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar p-8 space-y-8">
          {/* General Notes */}
          {feedback.clientNote && (
            <div className="bg-orange-500/5 border border-orange-500/20 rounded-[32px] p-8">
              <h4 className="text-[10px] font-black uppercase tracking-widest text-orange-500 mb-4 flex items-center gap-2">
                <MessageSquare className="w-3 h-3" />
                Athlete's Overall Assessment
              </h4>
              <p className="text-zinc-300 italic font-serif text-lg leading-relaxed">
                "{feedback.clientNote}"
              </p>
            </div>
          )}

          {/* Exercise Breakdown */}
          <div className="space-y-4">
            <h4 className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-6 flex items-center gap-2">
              <Dumbbell className="w-3 h-3" />
              Exercise Specific Performance
            </h4>
            
            {loadingWorkout ? (
              <div className="p-12 text-center bg-zinc-900/30 border border-zinc-800 rounded-[32px] flex flex-col items-center gap-3">
                <Loader2 className="w-6 h-6 text-orange-500 animate-spin" />
                <p className="text-zinc-500 text-xs font-bold uppercase tracking-widest">Loading workout details...</p>
              </div>
            ) : workoutError ? (
              <div className="p-12 text-center bg-red-500/10 border border-red-500/30 rounded-[32px]">
                <p className="text-red-400 text-sm">{workoutError}</p>
              </div>
            ) : displayExercises.length === 0 ? (
              <div className="p-12 text-center bg-zinc-900/30 border border-dashed border-zinc-800 rounded-[32px]">
                <Activity className="w-8 h-8 text-zinc-800 mx-auto mb-4" />
                <p className="text-zinc-600 text-sm italic">Workout details could not be retrieved. The source document may have been removed.</p>
              </div>
            ) : (
              <div className="space-y-12">
                {(() => {
                  const blockOrder = ['Warm-Up', 'Conditioning', 'Cool Down'];
                  const grouped = displayExercises.reduce((acc, ex, idx) => {
                    const block = ex.block || 'Main Session';
                    if (!acc[block]) acc[block] = [];
                    acc[block].push({ ...ex, originalIndex: idx });
                    return acc;
                  }, {} as Record<string, (Exercise & { originalIndex: number })[]>);

                  const sortedBlockNames = Object.keys(grouped).sort((a, b) => {
                    const indexA = blockOrder.indexOf(a);
                    const indexB = blockOrder.indexOf(b);
                    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
                    if (indexA !== -1) return -1;
                    if (indexB !== -1) return 1;
                    return a.localeCompare(b);
                  });

                  return sortedBlockNames.map((blockName) => (
                    <div key={blockName} className="space-y-6">
                      <div className="flex items-center gap-3">
                        <div className="h-px w-8 bg-orange-500/30" />
                        <span className="text-[10px] font-black uppercase tracking-[0.3em] text-zinc-500">
                          {blockName}
                        </span>
                        <div className="h-px flex-1 bg-gradient-to-r from-orange-500/30 to-transparent" />
                      </div>
                      
                      <div className="grid grid-cols-1 gap-4">
                        {grouped[blockName].map(({ originalIndex, ...ex }) => (
                          <div 
                            key={originalIndex}
                            className={cn(
                              "group p-6 rounded-[32px] border transition-all flex flex-col md:flex-row md:items-center justify-between gap-6",
                              ex.isCompleted 
                                ? "bg-zinc-900/50 border-white/5 hover:border-green-500/30" 
                                : "bg-zinc-900/20 border-white/5 opacity-60 hover:opacity-100"
                            )}
                          >
                            <div className="flex items-center gap-6">
                              <div className={cn(
                                "w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border",
                                ex.isCompleted ? "bg-green-500/10 border-green-500/20 text-green-500" : "bg-zinc-800 border-white/5 text-zinc-500"
                              )}>
                                {ex.isCompleted ? <Check className="w-6 h-6" /> : <Circle className="w-6 h-6" />}
                              </div>
                              <div>
                                <h5 className="font-black text-lg text-white group-hover:text-orange-500 transition-colors uppercase tracking-tight">{ex.name}</h5>
                                <div className="flex items-center gap-3 mt-1 text-[10px] font-black uppercase tracking-widest text-zinc-500">
                                  <span>Target: {ex.sets}x{ex.reps} @ {ex.weight || 'Bodyweight'}</span>
                                  {ex.rest && <span>• Rest: {ex.rest}</span>}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-8 bg-zinc-950/80 px-8 py-4 rounded-[24px] border border-white/5">
                              <div className="text-center">
                                <p className="text-lg font-black text-white italic">{ex.completedSets || 0}</p>
                                <p className="text-[9px] font-black uppercase text-zinc-600 tracking-tighter">Sets</p>
                              </div>
                              <div className="w-px h-8 bg-white/5" />
                              <div className="text-center">
                                <p className="text-lg font-black text-white italic">{ex.completedReps || '-'}</p>
                                <p className="text-[9px] font-black uppercase text-zinc-600 tracking-tighter">Reps</p>
                              </div>
                              <div className="w-px h-8 bg-white/5" />
                              <div className="text-center">
                                <p className="text-lg font-black text-orange-500 italic">{ex.completedWeight || '-'}</p>
                                <p className="text-[9px] font-black uppercase text-zinc-600 tracking-tighter">Load</p>
                              </div>
                            </div>

                            {ex.clientNote && (
                              <div className="md:max-w-xs text-right hidden xl:block">
                                <p className="text-[10px] font-black uppercase text-zinc-600 mb-1">Exercise Note</p>
                                <p className="text-xs text-zinc-400 italic">"{ex.clientNote}"</p>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ));
                })()}
              </div>
            )}
          </div>
        </div>

        <div className="p-8 bg-zinc-900/50 border-t border-white/5 flex justify-end">
          <button 
            onClick={onClose}
            className="px-10 py-4 bg-orange-500 text-white rounded-2xl font-black text-[11px] uppercase tracking-widest hover:bg-orange-600 transition-all shadow-xl shadow-orange-500/20"
          >
            Acknowledge Performance
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function TemplatesView({ clients, showToast, confirmAction, profile }: { clients: UserProfile[], showToast: (m: string, t?: 'success' | 'error') => void, confirmAction: (t: string, m: string, c: () => void) => void, profile?: UserProfile }) {
  const [googleAccessToken, setGoogleAccessTokenState] = useState<string | null>(() => {
    try {
      return localStorage.getItem('google_access_token_fitwithnik');
    } catch {
      return null;
    }
  });

  const setGoogleAccessToken = (token: string | null) => {
    setGoogleAccessTokenState(token);
    try {
      if (token) {
        localStorage.setItem('google_access_token_fitwithnik', token);
      } else {
        localStorage.removeItem('google_access_token_fitwithnik');
      }
    } catch (e) {
      console.warn('Could not store google access token in localStorage:', e);
    }
  };

  const [selectedTemplate, setSelectedTemplate] = useState<WorkoutTemplate | null>(null);
  const [selectedProgram, setSelectedProgram] = useState<ProgramTemplate | null>(null);
  const [selectedNutritionTemplate, setSelectedNutritionTemplate] = useState<NutritionTemplate | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<NutritionTemplate | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showProgramModal, setShowProgramModal] = useState(false);
  const [showNutritionModal, setShowNutritionModal] = useState(false);
  const [selectedClient, setSelectedClient] = useState<UserProfile | null>(null);
  const [assignDate, setAssignDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [assigning, setAssigning] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteType, setPasteType] = useState<'workout' | 'nutrition'>('workout');
  const [pastedText, setPastedText] = useState('');
  const [customPrograms, setCustomPrograms] = useState<ProgramTemplate[]>([]);
  const [templates, setTemplates] = useState<WorkoutTemplate[]>([]);
  const [customNutrition, setCustomNutrition] = useState<NutritionTemplate[]>([]);
  const [templateTab, setTemplateTab] = useState<'workout' | 'nutrition' | 'exercises'>('workout');
  const [exerciseSearchQuery, setExerciseSearchQuery] = useState('');
  const [exerciseFilter, setExerciseFilter] = useState<'all' | 'has_video' | 'missing_video' | 'custom_only'>('all');
  const [previewVideoItem, setPreviewVideoItem] = useState<VaultExerciseItem | null>(null);
  const [editingExerciseItem, setEditingExerciseItem] = useState<VaultExerciseItem | null>(null);
  const [editingExerciseUrl, setEditingExerciseUrl] = useState('');
  const [isSavingExerciseUrl, setIsSavingExerciseUrl] = useState(false);
  const [libraryExercises, setLibraryExercises] = useState<ExerciseLibraryItem[]>([]);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const loadVaultData = useCallback(async (forceRefresh = false) => {
    if (!auth.currentUser) return;
    setVaultLoading(true);
    setVaultError(null);
    try {
      const [libRes, tmplRes, nutRes] = await Promise.allSettled([
        fetchExerciseLibrary(forceRefresh),
        fetchAllTemplates(forceRefresh),
        fetchNutritionTemplates(forceRefresh),
      ]);

      if (libRes.status === 'fulfilled') {
        setLibraryExercises(libRes.value);
      }
      if (tmplRes.status === 'fulfilled') {
        const allData = tmplRes.value as any[];
        setCustomPrograms(allData.filter(p => 'weeks' in p));
        setTemplates(allData.filter(p => !('weeks' in p)));
      } else {
        setVaultError(getReadableFirestoreError(tmplRes.reason));
      }
      if (nutRes.status === 'fulfilled') {
        setCustomNutrition(nutRes.value);
      }
    } catch (error) {
      setVaultError(getReadableFirestoreError(error));
    } finally {
      setVaultLoading(false);
    }
  }, []);

  useEffect(() => {
    loadVaultData(false);
  }, [loadVaultData]);

  const allVaultExercises = useMemo(() => {
    return extractAllVaultExercises(templates, WORKOUT_TEMPLATES, WEEKLY_PROGRAMS, libraryExercises);
  }, [templates, libraryExercises]);

  const filteredVaultExercises = useMemo(() => {
    return allVaultExercises.filter(item => {
      if (exerciseSearchQuery.trim()) {
        const q = exerciseSearchQuery.toLowerCase();
        const matchesName = item.name.toLowerCase().includes(q);
        const matchesBlock = item.block?.toLowerCase().includes(q);
        const matchesNote = item.coachNote?.toLowerCase().includes(q);
        const matchesSource = item.sourceName.toLowerCase().includes(q);
        if (!matchesName && !matchesBlock && !matchesNote && !matchesSource) {
          return false;
        }
      }

      if (exerciseFilter === 'has_video') {
        return isDirectVideoLink(item.youtubeLink);
      }
      if (exerciseFilter === 'missing_video') {
        return !isDirectVideoLink(item.youtubeLink);
      }
      if (exerciseFilter === 'custom_only') {
        return !!item.isCustom;
      }
      return true;
    });
  }, [allVaultExercises, exerciseSearchQuery, exerciseFilter]);

  const [isEditingTemplate, setIsEditingTemplate] = useState(false);
  const [editingTemplateName, setEditingTemplateName] = useState('');
  const [editingTemplateCategory, setEditingTemplateCategory] = useState('');
  const [editingTemplateDescription, setEditingTemplateDescription] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Video Search Modal States for TemplatesView
  const [videoSearchConfig, setVideoSearchConfig] = useState<{
    isOpen: boolean;
    exerciseName: string;
    currentUrl: string;
    onSelect: (url: string) => void;
  } | null>(null);
  const [modalSearchQuery, setModalSearchQuery] = useState('');
  const [modalSearchResults, setModalSearchResults] = useState<{title: string, url: string, channel?: string}[]>([]);
  const [isModalSearching, setIsModalSearching] = useState(false);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [isAuthorizingGDoc, setIsAuthorizingGDoc] = useState(false);
  const [gDocPendingExport, setGDocPendingExport] = useState<{ item: any, type: 'program' | 'workout' | 'nutrition' } | null>(null);

  const handleExportToGoogleDoc = async (item: any, type: 'program' | 'workout' | 'nutrition', forceUserOAuth = false) => {
    if (profile?.role !== 'admin') {
      showToast('Unauthorized: Only administrators can export protocols to Google Docs.', 'error');
      return;
    }

    let currentToken = googleAccessToken;

    if (forceUserOAuth && !currentToken) {
      try {
        setIsAuthorizingGDoc(true);
        const provider = new GoogleAuthProvider();
        provider.addScope('https://www.googleapis.com/auth/documents');
        provider.addScope('https://www.googleapis.com/auth/drive.file');
        const result = await signInWithPopup(auth, provider);
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          currentToken = credential.accessToken;
          if (setGoogleAccessToken) {
            setGoogleAccessToken(currentToken);
          }
          showToast('Google Account connected successfully! Transferring document...', 'success');
        } else {
          throw new Error('Failed to obtain Google access token.');
        }
      } catch (authError: any) {
        console.error('Google Auth Popup Error:', authError);
        showToast(`Google Authentication failed: ${authError.message || authError}`, 'error');
        return;
      } finally {
        setIsAuthorizingGDoc(false);
      }
    }

    const itemId = item.id || item.name;
    setExportingId(itemId);

    try {
      let sections: any[] = [];
      let protocolName = item.name;

      if (type === 'program') {
        sections = item.weeks?.flatMap((week: any) => 
          week.days?.map((day: any) => ({
            name: `Week ${week.weekNumber} - Day ${day.dayNumber}: ${day.label || 'Workout'}`,
            exercises: day.exercises?.map((e: any) => 
              `${e.name} — ${e.sets} sets x ${e.reps} reps (Rest: ${e.rest || '60s'})${e.weight ? `, Weight: ${e.weight}` : ''}${e.coachNote ? ` | Note: ${e.coachNote}` : ''}`
            ) || []
          })) || []
        ) || [];
      } else if (type === 'workout') {
        sections = [
          {
            name: "Exercises",
            exercises: item.exercises?.map((e: any) => 
              `${e.name} — ${e.sets} sets x ${e.reps} reps (Rest: ${e.rest || '60s'})${e.weight ? `, Weight: ${e.weight}` : ''}${e.coachNote ? ` | Note: ${e.coachNote}` : ''}`
            ) || []
          }
        ];
      } else if (type === 'nutrition') {
        sections = [
          {
            name: "Macronutrient Targets",
            exercises: [
              `Calories: ${item.targetMacros?.calories || 0} kcal`,
              `Protein: ${item.targetMacros?.protein || 0}g`,
              `Carbs: ${item.targetMacros?.carbs || 0}g`,
              `Fats: ${item.targetMacros?.fats || 0}g`
            ]
          },
          {
            name: "Guidelines & Protocols",
            exercises: item.guidelines || []
          }
        ];
        if (item.plannedMeals && item.plannedMeals.length > 0) {
          sections.push({
            name: "Meal Schedule",
            exercises: item.plannedMeals.map((m: any) => `${m.time || 'Meal'} — ${m.name}: ${m.notes || ''}`)
          });
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };

      if (currentToken) {
        headers['Authorization'] = `Bearer ${currentToken}`;
      }

      const response = await fetch('/api/create-gdoc', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          protocolId: item.id || '',
          protocolName,
          sections,
          userEmail: auth.currentUser?.email || profile?.email || ''
        })
      });

      const data = await response.json();

      if (!response.ok) {
        if (!currentToken && (response.status === 400 || response.status === 403 || response.status === 500)) {
          setGDocPendingExport({ item, type });
          return;
        }
        throw new Error(data.error || 'Failed to export protocol');
      }

      if (data.url) {
        window.open(data.url, '_blank');
        showToast('Protocol exported to Google Doc ✓', 'success');
      } else {
        throw new Error('No document URL returned from server.');
      }
    } catch (error: any) {
      console.error('Error exporting to Google Doc:', error);
      showToast(error.message || 'Error creating Google Document.', 'error');
    } finally {
      setExportingId(null);
    }
  };

  const downloadAsWordDoc = (item: any, type: 'program' | 'workout' | 'nutrition') => {
    let sections: any[] = [];
    let protocolName = item.name;

    if (type === 'program') {
      sections = item.weeks?.flatMap((week: any) => 
        week.days?.map((day: any) => ({
          name: `Week ${week.weekNumber} - Day ${day.dayNumber}: ${day.label || 'Workout'}`,
          exercises: day.exercises?.map((e: any) => 
            `${e.name} — ${e.sets} sets x ${e.reps} reps (Rest: ${e.rest || '60s'})${e.weight ? `, Weight: ${e.weight}` : ''}${e.coachNote ? ` | Note: ${e.coachNote}` : ''}`
          ) || []
        })) || []
      ) || [];
    } else if (type === 'workout') {
      sections = [
        {
          name: "Exercises",
          exercises: item.exercises?.map((e: any) => 
            `${e.name} — ${e.sets} sets x ${e.reps} reps (Rest: ${e.rest || '60s'})${e.weight ? `, Weight: ${e.weight}` : ''}${e.coachNote ? ` | Note: ${e.coachNote}` : ''}`
          ) || []
        }
      ];
    } else if (type === 'nutrition') {
      sections = [
        {
          name: "Macronutrient Targets",
          exercises: [
            `Calories: ${item.targetMacros?.calories || 0} kcal`,
            `Protein: ${item.targetMacros?.protein || 0}g`,
            `Carbs: ${item.targetMacros?.carbs || 0}g`,
            `Fats: ${item.targetMacros?.fats || 0}g`
          ]
        },
        {
          name: "Guidelines & Protocols",
          exercises: item.guidelines || []
        }
      ];
      if (item.plannedMeals && item.plannedMeals.length > 0) {
        sections.push({
          name: "Meal Schedule",
          exercises: item.plannedMeals.map((m: any) => `${m.time || 'Meal'} — ${m.name}: ${m.notes || ''}`)
        });
      }
    }

    const dateStr = format(new Date(), 'MMMM d, yyyy');
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>${protocolName}</title>
        <style>
          body {
            font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
            line-height: 1.6;
            color: #1a1a1a;
            margin: 40px;
          }
          .header-box {
            border-bottom: 3px solid #ea580c;
            padding-bottom: 12px;
            margin-bottom: 30px;
          }
          h1 {
            font-size: 26pt;
            color: #ea580c; /* Brand orange color */
            margin: 0 0 6px 0;
            font-weight: bold;
          }
          .subtitle {
            font-size: 11pt;
            color: #71717a;
            margin: 0;
            text-transform: uppercase;
            letter-spacing: 1px;
          }
          h2 {
            font-size: 16pt;
            color: #27272a;
            margin-top: 35px;
            margin-bottom: 15px;
            border-left: 5px solid #ea580c;
            padding-left: 12px;
            font-weight: bold;
          }
          ul {
            margin-top: 5px;
            margin-bottom: 25px;
            padding-left: 24px;
          }
          li {
            margin-bottom: 10px;
            font-size: 11pt;
            color: #3f3f46;
          }
          .footer {
            margin-top: 60px;
            border-top: 1px solid #e4e4e7;
            padding-top: 20px;
            font-size: 9pt;
            font-style: italic;
            color: #71717a;
            text-align: center;
          }
        </style>
      </head>
      <body>
        <div class="header-box">
          <h1>${protocolName}</h1>
          <p class="subtitle">Fit with Nik — Private Client Protocol</p>
        </div>
        
        ${sections.map(section => `
          <h2>${section.name}</h2>
          <ul>
            ${(section.exercises || []).map((exercise: string) => `
              <li>${exercise}</li>
            `).join('')}
          </ul>
        `).join('')}
        
        <div class="footer">
          Generated via Coach Admin Dashboard on ${dateStr}
        </div>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff' + htmlContent], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeFilename = protocolName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    link.download = `${safeFilename}_protocol.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('Vault Protocol downloaded as Microsoft Word document ✓', 'success');
  };

  // States for duplicating exercises into program
  const [showProgramAddExerciseModal, setShowProgramAddExerciseModal] = useState(false);
  const [progVaultTab, setProgVaultTab] = useState<'custom' | 'curated' | 'programs'>('custom');
  const [progSelectedSrcId, setProgSelectedSrcId] = useState<string>('');
  const [progSelectedSrcDayIdx, setProgSelectedSrcDayIdx] = useState<number>(0);

  // Vault templates are loaded once via loadVaultData()

  // Program scheduling state: map of day index to specific date string
  const [programDates, setProgramDates] = useState<Record<number, string>>({});
  const [programWorkoutsDraft, setProgramWorkoutsDraft] = useState<Record<number, Exercise[]>>({});
  const [activeEditingDay, setActiveEditingDay] = useState<number | null>(null);

  const deleteTemplate = async (id: string, type: 'workout' | 'program' = 'workout') => {
    confirmAction(
      'Protocol Removal',
      `Are you sure you want to permanently expunge this ${type} from the Vault?`,
      async () => {
        try {
          await deleteDoc(doc(db, 'templates', id)).catch(err => handleFirestoreError(err, OperationType.DELETE, `templates/${id}`));
          if (type === 'program') {
            setCustomPrograms(prev => prev.filter(p => p.id !== id));
          } else {
            setTemplates(prev => prev.filter(t => t.id !== id));
          }
          invalidateCache(CACHE_KEYS.TEMPLATES);
          showToast(`${type.charAt(0).toUpperCase() + type.slice(1)} successfully removed from Vault`);
        } catch (error) {
          console.error(`Error deleting ${type}:`, error);
          showToast(`Failed to expunge ${type}`, 'error');
        }
      }
    );
  };

  const duplicateTemplate = async (template: any, isProgram: boolean) => {
    try {
      const templateData = sanitizeFirestorePayload({
        ...template,
        name: `${template.name} (Copy)`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        isCustom: true,
        type: isProgram ? 'program' : 'workout',
      });
      delete templateData.id;

      const docRef = await addDoc(collection(db, 'templates'), templateData);
      const created = { ...templateData, id: docRef.id, createdAt: new Date() };
      if (isProgram) {
        setCustomPrograms(prev => [created, ...prev]);
      } else {
        setTemplates(prev => [created, ...prev]);
      }
      invalidateCache(CACHE_KEYS.TEMPLATES);
      showToast(`Protocol "${template.name}" duplicated successfully!`);
    } catch (error) {
      console.error('Error duplicating template:', error);
      showToast('Failed to duplicate template', 'error');
    }
  };

  const deleteNutritionTemplate = async (id: string) => {
    confirmAction(
      'Protocol Removal',
      'Are you sure you want to permanently expunge this nutrition strategy from the Vault?',
      async () => {
        try {
          await deleteDoc(doc(db, 'nutritionTemplates', id)).catch(err => handleFirestoreError(err, OperationType.DELETE, `nutritionTemplates/${id}`));
          setCustomNutrition(prev => prev.filter(n => n.id !== id));
          invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
          showToast('Nutrition strategy successfully removed');
        } catch (error) {
          console.error('Error deleting nutrition template:', error);
          showToast('Failed to expunge strategy', 'error');
        }
      }
    );
  };

  // Initialize dates and exercises when program is selected
  useEffect(() => {
    if (selectedProgram && selectedProgram.weeks && selectedProgram.weeks.length > 0) {
      const initialDates: Record<number, string> = {};
      const initialExercises: Record<number, Exercise[]> = {};
      const days = selectedProgram.weeks[0].days || [];
      days.forEach((day, i) => {
        initialDates[i] = format(addDays(new Date(), i), 'yyyy-MM-dd');
        const template = WORKOUT_TEMPLATES.find(t => t.id === day.workoutTemplateId);
        const baseExs = template ? JSON.parse(JSON.stringify(template.exercises)) : (day.exercises || []);
        const { enriched } = enrichExercisesWithVault(baseExs, allVaultExercises);
        initialExercises[i] = enriched;
      });
      setProgramDates(initialDates);
      setProgramWorkoutsDraft(initialExercises);
      setActiveEditingDay(null);
    }
  }, [selectedProgram, allVaultExercises]);

  const moveDay = (index: number, direction: 'up' | 'down') => {
    if (!selectedProgram || !selectedProgram.weeks || selectedProgram.weeks.length === 0) return;
    const newWeeks = [...selectedProgram.weeks];
    const days = [...newWeeks[0].days];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    
    if (targetIndex < 0 || targetIndex >= days.length) return;
    
    // Swap days in the template structure
    [days[index], days[targetIndex]] = [days[targetIndex], days[index]];
    
    // Re-index day numbers
    days.forEach((d, idx) => d.dayNumber = idx + 1);
    
    newWeeks[0].days = days;
    setSelectedProgram({...selectedProgram, weeks: newWeeks});

    // Also swap the draft data (dates and exercises) which are indexed by position
    const newDates = { ...programDates };
    const newWorkouts = { ...programWorkoutsDraft };
    
    const tempDate = newDates[index];
    newDates[index] = newDates[targetIndex];
    newDates[targetIndex] = tempDate;

    const tempWorkout = newWorkouts[index];
    newWorkouts[index] = newWorkouts[targetIndex];
    newWorkouts[targetIndex] = tempWorkout;
    
    setProgramDates(newDates);
    setProgramWorkoutsDraft(newWorkouts);
    
    if (activeEditingDay === index) setActiveEditingDay(targetIndex);
    else if (activeEditingDay === targetIndex) setActiveEditingDay(index);
  };

  const moveDraftExercise = (dayIdx: number, exIdx: number, direction: 'up' | 'down') => {
    const newWorkouts = { ...programWorkoutsDraft };
    const exercises = [...(newWorkouts[dayIdx] || [])];
    const targetIndex = direction === 'up' ? exIdx - 1 : exIdx + 1;
    
    if (targetIndex < 0 || targetIndex >= exercises.length) return;
    
    [exercises[exIdx], exercises[targetIndex]] = [exercises[targetIndex], exercises[exIdx]];
    newWorkouts[dayIdx] = exercises;
    setProgramWorkoutsDraft(newWorkouts);
  };

  const updateDraftExercise = (dayIdx: number, exIdx: number, field: keyof Exercise, value: any) => {
    setProgramWorkoutsDraft(prev => {
      const newDraft = { ...prev };
      const newDayExercises = [...(newDraft[dayIdx] || [])];
      const currentEx = newDayExercises[exIdx] || { name: '', youtubeLink: '', sets: 3, reps: '12', weight: '', rest: '60s', coachNote: '', block: 'Conditioning' };
      
      newDayExercises[exIdx] = { ...currentEx, [field]: value };

      if (field === 'name' && typeof value === 'string' && value.trim().length >= 3) {
        const match = findVaultExerciseMatch(value, allVaultExercises);
        if (match && isDirectVideoLink(match.youtubeLink)) {
          if (!isDirectVideoLink(currentEx.youtubeLink)) {
            newDayExercises[exIdx].youtubeLink = match.youtubeLink;
            if (!newDayExercises[exIdx].coachNote && match.coachNote) {
              newDayExercises[exIdx].coachNote = match.coachNote;
            }
            if (match.block) newDayExercises[exIdx].block = match.block;
          }
        }
      }

      newDraft[dayIdx] = newDayExercises;
      return newDraft;
    });
  };

  const handleAutoLinkDraftDay = (dayIdx: number) => {
    const dayExercises = programWorkoutsDraft[dayIdx] || [];
    const { enriched, matchCount } = enrichExercisesWithVault(dayExercises, allVaultExercises);
    setProgramWorkoutsDraft(prev => ({ ...prev, [dayIdx]: enriched }));
    saveExercisesToGlobalLibrary(enriched, selectedProgram?.name ? `Program: ${selectedProgram.name}` : 'User Program');
    invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);
    if (matchCount > 0) {
      showToast(`Linked ${matchCount} exercise${matchCount === 1 ? '' : 's'} with video demos from Vault!`, 'success');
    } else {
      showToast('All exercises linked or no matching Vault video links found.', 'success');
    }
  };

  const addDraftExercise = (dayIdx: number) => {
    setProgramWorkoutsDraft(prev => {
      const newDraft = { ...prev };
      newDraft[dayIdx] = [...(newDraft[dayIdx] || []), { name: '', youtubeLink: '', sets: 3, reps: '12', weight: '', rest: '60s', coachNote: '', block: 'Conditioning' }];
      return newDraft;
    });
  };

  const removeDraftExercise = (dayIdx: number, exIdx: number) => {
    setProgramWorkoutsDraft(prev => {
      const newDraft = { ...prev };
      newDraft[dayIdx] = (newDraft[dayIdx] || []).filter((_, i) => i !== exIdx);
      return newDraft;
    });
  };

  const openVideoSearchModal = (config: { exerciseName: string; currentUrl: string; onSelect: (url: string) => void }) => {
    setVideoSearchConfig({
      isOpen: true,
      ...config
    });
    setModalSearchQuery(config.exerciseName);
    setModalSearchResults([]);
    setIsModalSearching(false);
    setPreviewingId(null);
    
    if (config.exerciseName.trim()) {
      handleModalSearch(config.exerciseName);
    }
  };

  const handleModalSearch = async (queryText: string) => {
    if (!queryText.trim()) return;
    setIsModalSearching(true);
    setModalSearchResults([]);
    setPreviewingId(null);
    try {
      const results = await searchExerciseVideos(queryText);
      setModalSearchResults(results || []);
    } catch (error) {
      console.error("Error in modal video search:", error);
    } finally {
      setIsModalSearching(false);
    }
  };

  const handleSaveCustomExerciseUrl = async () => {
    if (!editingExerciseItem) return;
    setIsSavingExerciseUrl(true);
    try {
      const targetName = editingExerciseItem.name.trim().toLowerCase();
      const newUrl = editingExerciseUrl.trim();

      // Persist directly into the Global Exercise Library in Firestore
      await updateLibraryExerciseLink(editingExerciseItem.name, newUrl, editingExerciseItem.coachNote);

      // Find any custom template in Firestore that has this exercise and update it
      let updatedCount = 0;
      for (const t of templates) {
        if (!t.id) continue;
        let modified = false;
        const updatedExercises = (t.exercises || []).map(ex => {
          if (ex.name && ex.name.trim().toLowerCase() === targetName) {
            modified = true;
            return { ...ex, youtubeLink: newUrl };
          }
          return ex;
        });

        if (modified) {
          await updateDoc(doc(db, 'templates', t.id), {
            exercises: updatedExercises,
            updatedAt: serverTimestamp()
          });
          updatedCount++;
        }
      }

      // Also update custom program templates if matching
      for (const p of customPrograms) {
        if (!p.id || !p.weeks) continue;
        let modified = false;
        const updatedWeeks = p.weeks.map(w => ({
          ...w,
          days: (w.days || []).map(d => ({
            ...d,
            exercises: (d.exercises || []).map(ex => {
              if (ex.name && ex.name.trim().toLowerCase() === targetName) {
                modified = true;
                return { ...ex, youtubeLink: newUrl };
              }
              return ex;
            })
          }))
        }));

        if (modified) {
          await updateDoc(doc(db, 'templates', p.id), {
            weeks: updatedWeeks,
            updatedAt: serverTimestamp()
          });
          updatedCount++;
        }
      }

      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);
      invalidateCache(CACHE_KEYS.TEMPLATES);
      await loadVaultData(true);

      showToast(`Updated video demo link for "${editingExerciseItem.name}" in Global Library!`, 'success');
      setEditingExerciseItem(null);
      setEditingExerciseUrl('');
    } catch (error) {
      console.error('Error saving exercise video URL:', error);
      showToast('Failed to save exercise video URL', 'error');
    } finally {
      setIsSavingExerciseUrl(false);
    }
  };

  const handleAssignSingle = async () => {
    if (!selectedTemplate || !selectedClient || !assignDate) return;
    setAssigning(true);
    try {
      const { enriched: finalExercises } = enrichExercisesWithVault(selectedTemplate.exercises || [], allVaultExercises);

      saveExercisesToGlobalLibrary(finalExercises, selectedTemplate.name || 'Assigned Template');
      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);

      const workoutRef = await addDoc(collection(db, 'workouts'), sanitizeFirestorePayload({
        clientId: selectedClient.uid,
        weekNumber: 1,
        dayNumber: 1,
        exercises: finalExercises,
        scheduledDate: assignDate,
        createdAt: serverTimestamp()
      }));

      invalidateClientCaches(selectedClient.uid);

      await sendInAppNotification(
        selectedClient.uid,
        'New Workout Assigned',
        `Coach Nik assigned the "${selectedTemplate.name}" workout to your schedule.`,
        'workout',
        workoutRef.id
      );

      showToast(`Template "${selectedTemplate.name}" assigned to ${selectedClient.displayName}`);
      setShowAssignModal(false);
      setSelectedTemplate(null);
      setSelectedClient(null);
    } catch (error) {
      console.error('Error assigning template:', error);
      showToast('Failed to assign template', 'error');
    } finally {
      setAssigning(false);
    }
  };

  const handleAssignProgram = async () => {
    if (!selectedProgram || !selectedClient || !selectedProgram.weeks || selectedProgram.weeks.length === 0) return;
    
    // Check if all dates are selected
    const workoutsToCreate = selectedProgram.weeks[0]?.days || [];
    if (Object.keys(programDates).length < workoutsToCreate.length) {
      showToast('Please select dates for all workouts', 'error');
      return;
    }

    setAssigning(true);
    try {
      const batch = [];
      
      for (let i = 0; i < workoutsToCreate.length; i++) {
        const scheduledDate = programDates[i];
        const rawExercises = programWorkoutsDraft[i] || [];
        const cleanExercises = rawExercises.filter(e => e.name.trim() !== '');
        const { enriched: finalExercises } = enrichExercisesWithVault(cleanExercises, allVaultExercises);

        saveExercisesToGlobalLibrary(finalExercises, selectedProgram.name || 'Assigned Program');

        batch.push(addDoc(collection(db, 'workouts'), sanitizeFirestorePayload({
          clientId: selectedClient.uid,
          weekNumber: 1,
          dayNumber: i + 1,
          exercises: finalExercises,
          scheduledDate: scheduledDate,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          status: 'pending'
        })));
      }

      await Promise.all(batch);
      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);
      invalidateClientCaches(selectedClient.uid);

      await sendInAppNotification(
        selectedClient.uid,
        'New Program Assigned',
        `Coach Nik assigned the "${selectedProgram.name}" program to your schedule.`,
        'workout'
      );

      showToast(`Program "${selectedProgram.name}" assigned to ${selectedClient.displayName}`);
      setShowProgramModal(false);
      setSelectedProgram(null);
      setSelectedClient(null);
      setProgramDates({});
      setProgramWorkoutsDraft({});
    } catch (error) {
      console.error('Error assigning program:', error);
      showToast('Failed to assign program', 'error');
    } finally {
      setAssigning(false);
    }
  };

  const handleSaveTemplateChanges = async () => {
    if (!selectedProgram) return;
    setSavingTemplate(true);
    try {
      const allProgramExercises: Exercise[] = [];
      const updatedWeeks = [{
        weekNumber: 1,
        days: selectedProgram.weeks[0].days.map((day, i) => {
          const rawExercises = programWorkoutsDraft[i] || [];
          const { enriched } = enrichExercisesWithVault(rawExercises, allVaultExercises);
          allProgramExercises.push(...enriched);
          return {
            ...day,
            exercises: enriched
          };
        })
      }];

      saveExercisesToGlobalLibrary(allProgramExercises, editingTemplateName || selectedProgram.name || 'Program Template');
      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);

      const templateData = sanitizeFirestorePayload({
        name: editingTemplateName,
        category: editingTemplateCategory,
        description: editingTemplateDescription,
        weeks: updatedWeeks,
        updatedAt: serverTimestamp(),
        isCustom: true,
        type: 'program'
      });

      if (selectedProgram.isCustom && selectedProgram.id) {
        await updateDoc(doc(db, 'templates', selectedProgram.id), templateData);
        showToast('Template updated successfully');
      } else {
        await addDoc(collection(db, 'templates'), {
          ...templateData,
          createdAt: serverTimestamp()
        });
        showToast('New template saved successfully');
      }

      invalidateCache(CACHE_KEYS.TEMPLATES);
      await loadVaultData(true);

      setShowProgramModal(false);
      setIsEditingTemplate(false);
      setSelectedProgram(null);
    } catch (error) {
      console.error('Error saving template:', error);
      showToast('Failed to save template', 'error');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleAssignNutrition = async () => {
    if (!selectedNutritionTemplate || !selectedClient) return;
    setAssigning(true);
    try {
      // 1. Deactivate old plans for this client
      const q = query(collection(db, 'nutritionPlans'), where('clientId', '==', selectedClient.uid), where('isActive', '==', true));
      const oldPlans = await getDocs(q);
      for (const d of oldPlans.docs) {
        await updateDoc(doc(db, 'nutritionPlans', d.id), { isActive: false });
      }

      // 2. Create new plan from template
      const planData = {
        clientId: selectedClient.uid,
        name: selectedNutritionTemplate.name,
        description: selectedNutritionTemplate.description,
        targetMacros: selectedNutritionTemplate.targetMacros,
        guidelines: selectedNutritionTemplate.guidelines,
        plannedMeals: selectedNutritionTemplate.plannedMeals || [],
        recommendedFoods: [],
        restrictedFoods: [],
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        assignedFromTemplateId: selectedNutritionTemplate.id
      };

      const nutritionRef = await addDoc(collection(db, 'nutritionPlans'), sanitizeFirestorePayload(planData));
      invalidateClientCaches(selectedClient.uid);

      await sendInAppNotification(
        selectedClient.uid,
        'Nutrition Protocol Updated',
        `Coach Nik assigned the "${selectedNutritionTemplate.name}" nutrition protocol to you.`,
        'general',
        nutritionRef.id
      );

      showToast(`Nutrition Protocol "${selectedNutritionTemplate.name}" assigned to ${selectedClient.displayName}`);
      setShowNutritionModal(false);
      setSelectedNutritionTemplate(null);
      setSelectedClient(null);
    } catch (error) {
      console.error('Error assigning nutrition:', error);
      showToast('Failed to assign nutrition protocol', 'error');
    } finally {
      setAssigning(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (['xls', 'xlsx', 'csv'].includes(ext)) {
      showToast('For precision spreadsheet mapping, please use the Olympic Sheet Synchronizer below!', 'error');
      e.target.value = '';
      return;
    }

    setParsingFile(true);
    try {
      const content = await getFileContentAsText(file);
      const parsedProgram = await parseWorkoutFile(content, file.name);
      
      if (parsedProgram && !parsedProgram.error && parsedProgram.weeks) {
        const newDoc = sanitizeFirestorePayload({
          ...parsedProgram,
          type: 'program',
          createdAt: serverTimestamp(),
          isCustom: true
        });
        const ref = await addDoc(collection(db, 'templates'), newDoc);
        setCustomPrograms(prev => [{ ...newDoc, id: ref.id, createdAt: new Date() }, ...prev]);
        invalidateCache(CACHE_KEYS.TEMPLATES);
        showToast(`Custom program "${parsedProgram.name}" generated and saved!`);
      } else {
        const errorMsg = parsedProgram?.error || 'Failed to parse workout file. Please try a different format.';
        showToast(errorMsg, 'error');
      }
    } catch (error: any) {
      console.error('Error uploading workout file:', error);
      showToast(error?.message || 'Error processing file', 'error');
    } finally {
      setParsingFile(false);
      e.target.value = '';
    }
  };

  const handleTextPaste = async (content: string) => {
    setParsingFile(true);
    try {
      const parsedProgram = await parseWorkoutFile(content, "Pasted Content");
      
      if (parsedProgram) {
        const hasWeeks = parsedProgram.weeks && Array.isArray(parsedProgram.weeks) && parsedProgram.weeks.length > 0;
        const newDoc = sanitizeFirestorePayload({
          ...parsedProgram,
          type: hasWeeks ? 'program' : 'workout',
          createdAt: serverTimestamp(),
          isCustom: true
        });
        const ref = await addDoc(collection(db, 'templates'), newDoc);
        const created = { ...newDoc, id: ref.id, createdAt: new Date() };
        if (hasWeeks) {
          setCustomPrograms(prev => [created, ...prev]);
        } else {
          setTemplates(prev => [created, ...prev]);
        }
        invalidateCache(CACHE_KEYS.TEMPLATES);
        showToast(`Custom program "${parsedProgram.name}" generated from paste and saved!`);
      } else {
        showToast('Failed to parse pasted text. Please ensure it contains workout details.', 'error');
      }
    } catch (error) {
      console.error('Error parsing pasted text:', error);
      showToast('Error processing content', 'error');
    } finally {
      setParsingFile(false);
    }
  };

  const handleNutritionTextPaste = async (text: string) => {
    if (!text.trim()) return;

    setParsingFile(true);
    try {
      const response = await fetch('/api/nutrition/analyze-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(errorText || 'Failed to analyze nutrition strategy');
      }

      const analysis = await response.json();
      
      if (analysis) {
        const payload = sanitizeFirestorePayload({
          name: analysis.name || 'Pasted Strategy',
          description: analysis.description || 'AI analyzed nutrition strategy from manual entry',
          targetMacros: analysis.targetMacros || { calories: 0, protein: 0, carbs: 0, fats: 0 },
          guidelines: analysis.guidelines || [],
          plannedMeals: analysis.plannedMeals || [],
          recommendedFoods: analysis.recommendedFoods || [],
          restrictedFoods: analysis.restrictedFoods || [],
          createdAt: serverTimestamp(),
          isCustom: true
        });
        const ref = await addDoc(collection(db, 'nutritionTemplates'), payload);
        setCustomNutrition(prev => [{ ...payload, id: ref.id } as NutritionTemplate, ...prev]);
        invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
        showToast(`Nutrition protocol "${analysis.name || 'Custom'}" generated and saved to Vault!`);
      } else {
        showToast('Failed to parse nutrition strategy.', 'error');
      }
    } catch (error: any) {
      console.error('Error parsing nutrition text:', error);
      showToast(`Error: ${error.message}`, 'error');
    } finally {
      setParsingFile(false);
    }
  };

  const handleNutritionUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setParsingFile(true);
    try {
      const extension = file.name.split('.').pop()?.toLowerCase();
      let analysis;

      if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') {
        const textContent = await getFileContentAsText(file);
        const response = await fetch('/api/nutrition/analyze-text', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: textContent }),
        });
        
        if (!response.ok) {
          const text = await response.text();
          throw new Error(text || `Failed to analyze nutrition sheet (Status ${response.status})`);
        }
        
        analysis = await response.json();
      } else {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch('/api/nutrition/analyze', {
          method: 'POST',
          body: formData,
        });

        if (!response.ok) {
          const text = await response.text();
          console.error('Server error response:', text);
          let errorData = {};
          try {
            errorData = JSON.parse(text);
          } catch (e) {}
          throw new Error((errorData as any).details || (errorData as any).error || `Failed to analyze nutrition plan (Status ${response.status})`);
        }

        const responseText = await response.text();
        try {
          analysis = JSON.parse(responseText);
        } catch (err) {
          console.error('Failed to parse analysis JSON. Response text:', responseText);
          throw new Error('Server returned invalid data format. Check console for details.');
        }
      }
      
      if (analysis) {
        const payload = sanitizeFirestorePayload({
          name: analysis.name || file.name.replace(/\.[^/.]+$/, ""),
          description: analysis.description || 'AI analyzed nutrition strategy',
          targetMacros: analysis.targetMacros || { calories: 0, protein: 0, carbs: 0, fats: 0 },
          guidelines: analysis.guidelines || [],
          plannedMeals: analysis.plannedMeals || [],
          recommendedFoods: analysis.recommendedFoods || [],
          restrictedFoods: analysis.restrictedFoods || [],
          createdAt: serverTimestamp(),
          isCustom: true
        });
        const ref = await addDoc(collection(db, 'nutritionTemplates'), payload);
        setCustomNutrition(prev => [{ ...payload, id: ref.id } as NutritionTemplate, ...prev]);
        invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
        showToast(`Nutrition protocol "${analysis.name || 'Custom'}" generated and saved to Vault!`);
      } else {
        showToast('Failed to parse nutrition file. Gemini couldn\'t extract enough detail.', 'error');
      }
    } catch (error: any) {
      console.error('Error uploading nutrition file:', error);
      showToast(error.message || 'Error processing file. Ensure it is a valid protocol.', 'error');
    } finally {
      setParsingFile(false);
      // Clear input
      e.target.value = '';
    }
  };

  const allNutrition = [...NUTRITION_TEMPLATES, ...customNutrition];
  const allPrograms = [...WEEKLY_PROGRAMS, ...customPrograms];
  const allWorkoutTemplates = [...WORKOUT_TEMPLATES, ...templates];

  return (
    <div className="space-y-12">
      {/* Sub-Tabs for Templates */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap gap-2 p-1.5 bg-zinc-900 border border-zinc-800 rounded-2xl w-fit mx-auto lg:mx-0">
          <button
            onClick={() => setTemplateTab('workout')}
            className={cn(
              "px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-2",
              templateTab === 'workout' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
            )}
          >
            <Zap className="w-3.5 h-3.5" />
            Workout Programs
          </button>
          <button
            onClick={() => setTemplateTab('nutrition')}
            className={cn(
              "px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-2",
              templateTab === 'nutrition' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
            )}
          >
            <Utensils className="w-3.5 h-3.5" />
            Nutrition Protocols
          </button>
          <button
            onClick={() => setTemplateTab('exercises')}
            className={cn(
              "px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-2",
              templateTab === 'exercises' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
            )}
          >
            <PlaySquare className="w-3.5 h-3.5" />
            Master Video Directory ({allVaultExercises.length})
          </button>
        </div>
        <button
          onClick={() => loadVaultData(true)}
          disabled={vaultLoading}
          className="px-4 py-2.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-[10px] font-black uppercase tracking-widest text-zinc-300 flex items-center gap-2 transition-all disabled:opacity-50"
        >
          {vaultLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />}
          Refresh Vault
        </button>
      </div>

      {vaultError && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
          {vaultError}
        </div>
      )}

      {templateTab === 'workout' ? (
        <>
          {/* Upload Section */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-[40px] p-10 relative overflow-hidden group">
            <div className="absolute top-0 right-0 p-10 opacity-5 group-hover:opacity-10 transition-opacity">
              <Upload className="w-32 h-32 text-orange-500" />
            </div>
            <div className="relative z-10 flex flex-col md:flex-row items-center justify-between gap-8">
              <div className="space-y-4 text-center md:text-left">
                <div className="inline-flex p-3 bg-orange-500/10 rounded-2xl text-orange-500">
                  <Sparkles className="w-6 h-6" />
                </div>
                <h2 className="text-3xl font-black uppercase tracking-tight">AI Template Generator</h2>
                <p className="text-zinc-400 max-w-md leading-relaxed">
                  Upload your workout splits in document or spreadsheet format. Nik's AI will analyze the content and generate a fully structured template for you.
                </p>
              </div>
              
              <label className={cn(
                "flex flex-col items-center justify-center border-2 border-dashed border-zinc-800 rounded-[32px] p-10 cursor-pointer hover:border-orange-500/50 transition-all bg-zinc-950 min-w-[300px]",
                parsingFile && "opacity-50 cursor-not-allowed"
              )}>
                {parsingFile ? (
                  <div className="flex flex-col items-center gap-4">
                    <Loader2 className="w-10 h-10 text-orange-500 animate-spin" />
                    <span className="text-sm font-bold text-zinc-500 uppercase tracking-widest">Nik is analyzing...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-4">
                    <div className="p-4 bg-orange-500/10 rounded-2xl text-orange-500">
                      <Upload className="w-8 h-8" />
                    </div>
                    <div className="text-center">
                      <span className="block text-white font-bold">Upload Split File</span>
                      <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-widest mt-1">DOC, TXT, CSV, XLS</span>
                    </div>
                  </div>
                )}
                <input type="file" className="hidden" onChange={handleFileUpload} disabled={parsingFile} accept=".txt,.doc,.docx,.csv,.xls,.xlsx" />
              </label>

              <button 
                onClick={() => {
                  setPasteType('workout');
                  setShowPasteModal(true);
                }}
                disabled={parsingFile}
                className="flex flex-col items-center justify-center border-2 border-dashed border-zinc-800 rounded-[32px] p-10 cursor-pointer hover:border-orange-500/50 transition-all bg-zinc-950 min-w-[300px] h-full"
              >
                <div className="p-4 bg-orange-500/10 rounded-2xl text-orange-500">
                  <Sparkles className="w-8 h-8" />
                </div>
                <div className="text-center">
                  <span className="block text-white font-bold">AI Text Import</span>
                  <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-widest mt-1">Paste Program Text</span>
                </div>
              </button>
            </div>
          </section>

          {/* Google Sheets Sync System */}
          <GoogleSheetsSyncWidget showToast={showToast} />

          {/* Weekly Programs Section */}
          <section className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-orange-500/10 rounded-lg text-orange-500">
                  <Layers className="w-5 h-5" />
                </div>
                <h2 className="text-2xl font-bold">Program Library</h2>
              </div>
              <button
                onClick={() => {
                  setSelectedProgram({
                    id: "",
                    name: "Custom Training Split",
                    category: "General",
                    description: "Nik's personalized multi-day training protocol.",
                    weeks: [
                      {
                        weekNumber: 1,
                        days: [
                          { dayNumber: 1, label: "Day 1 - Push", exercises: [] }
                        ]
                      }
                    ],
                    isCustom: true,
                    type: "program"
                  } as any);
                  setProgramWorkoutsDraft({
                    0: []
                  });
                  setIsEditingTemplate(true);
                  setEditingTemplateName("Custom Training Split");
                  setEditingTemplateCategory("General");
                  setEditingTemplateDescription("Coach Nik's personalized multi-day training protocol.");
                  setActiveEditingDay(0);
                  setShowProgramModal(true);
                }}
                className="px-6 py-3 bg-zinc-900 border border-white/5 rounded-2xl text-[10px] font-black uppercase tracking-widest text-white hover:border-orange-500/30 transition-all flex items-center gap-2"
              >
                <Plus className="w-4 h-4 text-orange-500" />
                Create Custom Program Template
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {allPrograms.map((program) => (
                <div 
                  key={program.id || program.name} 
                  className="bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 flex flex-col hover:border-orange-500/30 transition-all group relative overflow-hidden"
                >
                  <div className="absolute top-0 right-0 p-6 opacity-5 group-hover:opacity-10 transition-opacity">
                    <Layers className="w-24 h-24 text-orange-500" />
                  </div>
                  <div className="flex items-start justify-between mb-6">
                    <div className="flex gap-2">
                      <span className="text-[10px] font-bold text-orange-500 uppercase tracking-widest bg-orange-500/10 px-3 py-1 rounded-full border border-orange-500/20">
                        {program.category}
                      </span>
                      {program.isCustom && (
                        <span className="text-[10px] font-bold text-purple-500 uppercase tracking-widest bg-purple-500/10 px-3 py-1 rounded-full border border-purple-500/20 flex items-center gap-1">
                          <Sparkles className="w-3 h-3" />
                          AI Generated
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest">
                      {program.weeks?.[0]?.days?.length || 0} Workouts
                    </span>
                  </div>
                  <h3 className="text-xl font-bold mb-3">{program.name}</h3>
                  <p className="text-zinc-500 text-sm mb-8 flex-1 leading-relaxed line-clamp-3">{program.description}</p>
                  
                  <div className="flex gap-2">
                    <button 
                      onClick={() => {
                        setSelectedProgram(program);
                        setIsEditingTemplate(false);
                        setShowProgramModal(true);
                      }}
                      className="flex-1 py-4 bg-orange-500 text-white font-bold rounded-2xl hover:bg-orange-600 transition-all flex items-center justify-center gap-2 shadow-lg shadow-orange-500/20"
                    >
                      <Calendar className="w-5 h-5" />
                      Schedule
                    </button>
                    <button 
                      onClick={() => {
                        setSelectedProgram(program);
                        setIsEditingTemplate(true);
                        setEditingTemplateName(program.name);
                        setEditingTemplateCategory(program.category);
                        setEditingTemplateDescription(program.description);
                        setShowProgramModal(true);
                      }}
                      className="p-4 bg-zinc-800 text-zinc-400 hover:text-white rounded-2xl transition-all"
                      title="Edit Template"
                    >
                      <Edit2 className="w-5 h-5" />
                    </button>
                    <button 
                      onClick={() => duplicateTemplate(program, true)}
                      className="p-4 bg-zinc-800 text-zinc-400 hover:text-blue-500 rounded-2xl transition-all"
                      title="Duplicate Program"
                    >
                      <Copy className="w-5 h-5" />
                    </button>
                    {profile?.role === 'admin' && (
                      <>
                        <button 
                          onClick={() => downloadAsWordDoc(program, 'program')}
                          className="p-4 bg-zinc-800 text-zinc-400 hover:text-orange-500 rounded-2xl transition-all flex items-center justify-center"
                          title="Download as Microsoft Word"
                        >
                          <Download className="w-5 h-5" />
                        </button>
                        <button 
                          onClick={() => handleExportToGoogleDoc(program, 'program')}
                          disabled={exportingId !== null}
                          className="p-4 bg-zinc-800 text-zinc-400 hover:text-blue-400 rounded-2xl transition-all flex items-center justify-center"
                          title="Export to Google Doc"
                        >
                          {exportingId === (program.id || program.name) ? (
                            <Loader2 className="w-5 h-5 animate-spin text-orange-500" />
                          ) : (
                            <FileText className="w-5 h-5" />
                          )}
                        </button>
                      </>
                    )}
                    {program.id && !WEEKLY_PROGRAMS.some(wp => wp.id === program.id) && (
                      <button 
                        onClick={() => deleteTemplate(program.id!, 'program')}
                        className="p-4 bg-zinc-800 text-zinc-500 hover:text-red-500 rounded-2xl transition-all"
                        title="Delete Program"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Single Workout Templates Section */}
          <section className="space-y-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-zinc-800 rounded-lg text-zinc-400">
                <BookOpen className="w-5 h-5" />
              </div>
              <h2 className="text-2xl font-bold">Single Workouts</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {allWorkoutTemplates.map((template) => (
                <div 
                  key={template.id} 
                  className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 flex flex-col hover:border-orange-500/30 transition-all group relative"
                >
                  <div className="flex items-start justify-between mb-4">
                    <div className="p-3 bg-zinc-950 rounded-2xl text-zinc-500 group-hover:text-orange-500 transition-colors">
                      <BookOpen className="w-6 h-6" />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest bg-zinc-950 px-3 py-1 rounded-full border border-zinc-800">
                        {template.category}
                      </span>
                      {template.id && !WORKOUT_TEMPLATES.some(wt => wt.id === template.id) && (
                        <button 
                          onClick={() => deleteTemplate(template.id!)}
                          className="p-3 bg-zinc-950 text-zinc-500 hover:text-red-500 rounded-xl border border-zinc-800 transition-all shadow-md active:scale-95"
                          title="Expunge Strategy"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  <h3 className="text-lg font-bold mb-2">{template.name}</h3>
                  <div className="flex-1" />
                  <div className="space-y-3 mt-4">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <span>Exercises</span>
                      <span className="font-bold">{template.exercises?.length || 0}</span>
                    </div>
                    <div className="flex gap-2">
                      <button 
                        onClick={() => {
                          setSelectedTemplate(template);
                          setShowAssignModal(true);
                        }}
                        className="flex-1 py-3 bg-zinc-800 text-white font-bold rounded-xl hover:bg-zinc-700 transition-all flex items-center justify-center gap-2"
                      >
                        <Plus className="w-4 h-4" />
                        Assign
                      </button>
                      <button 
                        onClick={() => {
                          const tempProgram: ProgramTemplate = {
                            name: template.name,
                            category: template.category || 'General',
                            description: template.description || '',
                            weeks: [{
                              weekNumber: 1,
                              days: [{ dayNumber: 1, label: 'Workout', exercises: template.exercises || [] }]
                            }],
                            isCustom: false
                          };
                          setSelectedProgram(tempProgram);
                          setIsEditingTemplate(true);
                          setEditingTemplateName(tempProgram.name);
                          setEditingTemplateCategory(tempProgram.category);
                          setEditingTemplateDescription(tempProgram.description);
                          setShowProgramModal(true);
                        }}
                        className="p-3 bg-zinc-950 text-zinc-500 hover:text-white rounded-xl transition-all"
                        title="Edit & Save to Library"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => duplicateTemplate(template, false)}
                        className="p-3 bg-zinc-950 text-zinc-500 hover:text-blue-500 rounded-xl transition-all"
                        title="Duplicate Workout"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                      {profile?.role === 'admin' && (
                        <>
                          <button 
                            onClick={() => downloadAsWordDoc(template, 'workout')}
                            className="p-3 bg-zinc-950 text-zinc-500 hover:text-orange-500 rounded-xl transition-all flex items-center justify-center"
                            title="Download as Microsoft Word"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <button 
                            onClick={() => handleExportToGoogleDoc(template, 'workout')}
                            disabled={exportingId !== null}
                            className="p-3 bg-zinc-950 text-zinc-500 hover:text-blue-400 rounded-xl transition-all flex items-center justify-center"
                            title="Export to Google Doc"
                          >
                            {exportingId === (template.id || template.name) ? (
                              <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
                            ) : (
                              <FileText className="w-4 h-4" />
                            )}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      ) : templateTab === 'nutrition' ? (
        <>
          {/* Nutrition AI Upload Section */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-[40px] p-10 relative overflow-hidden group">
            <div className="absolute top-0 right-0 p-10 opacity-5 group-hover:opacity-10 transition-opacity">
              <Utensils className="w-32 h-32 text-orange-500" />
            </div>
            <div className="relative z-10 flex flex-col md:flex-row items-center justify-between gap-8">
              <div className="space-y-4 text-center md:text-left">
                <div className="inline-flex p-3 bg-orange-500/10 rounded-2xl text-orange-500">
                  <Sparkles className="w-6 h-6" />
                </div>
                <h2 className="text-3xl font-black uppercase tracking-tight">Protocol Digitizer</h2>
                <p className="text-zinc-400 max-w-md leading-relaxed">
                  Upload any nutrition plan (PDF, Doc, or Scan). Nik's system will extract the calories, macros, guidelines, and meal schedules directly into your Master Vault.
                </p>
              </div>
              
              <label className={cn(
                "flex flex-col items-center justify-center border-2 border-dashed border-zinc-800 rounded-[32px] p-10 cursor-pointer hover:border-orange-500/50 transition-all bg-zinc-950 min-w-[300px]",
                parsingFile && "opacity-50 cursor-not-allowed"
              )}>
                {parsingFile ? (
                  <div className="flex flex-col items-center gap-4">
                    <Loader2 className="w-10 h-10 text-orange-500 animate-spin" />
                    <span className="text-sm font-bold text-zinc-500 uppercase tracking-widest">Digitizing Protocol...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-4">
                    <div className="p-4 bg-orange-500/10 rounded-2xl text-orange-500">
                      <Upload className="w-8 h-8" />
                    </div>
                    <div className="text-center">
                      <span className="block text-white font-bold">Upload Nutrition Plan</span>
                      <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-widest mt-1">PDF, Excel/CSV, DOC, TXT, IMAGE</span>
                    </div>
                  </div>
                )}
                <input type="file" className="hidden" onChange={handleNutritionUpload} disabled={parsingFile} accept=".pdf,.doc,.docx,.txt,.jpg,.jpeg,.png,.xls,.xlsx,.csv" />
              </label>

              <div className="flex flex-col gap-4 w-full md:w-64">
                <button
                  onClick={() => {
                    setPasteType('nutrition');
                    setShowPasteModal(true);
                  }}
                  disabled={parsingFile}
                  className="flex items-center justify-center gap-3 p-6 bg-zinc-950 border border-zinc-800 rounded-[32px] hover:border-orange-500/50 transition-all group disabled:opacity-50"
                >
                  <div className="p-3 bg-zinc-900 rounded-xl text-zinc-500 group-hover:text-orange-500 transition-colors">
                    <FileType className="w-6 h-6" />
                  </div>
                  <div className="text-left">
                    <span className="block text-white font-bold text-sm">Paste Strategy</span>
                    <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-widest">JSON OR TEXT</span>
                  </div>
                </button>
              </div>
            </div>
          </section>

          <section className="space-y-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-500/10 rounded-lg text-orange-500">
              <Utensils className="w-5 h-5" />
            </div>
            <h2 className="text-2xl font-bold">Nutrition Protocol Library (Vault)</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {allNutrition.map((plan) => (
              <div 
                key={plan.id} 
                className="bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 flex flex-col hover:border-orange-500/30 transition-all group relative overflow-hidden"
              >
                <div className="absolute top-0 right-0 p-6 opacity-5 group-hover:opacity-10 transition-opacity">
                  <Utensils className="w-24 h-24 text-orange-500" />
                </div>
                <div className="flex items-start justify-between mb-6">
                  <h3 className="font-black text-xl uppercase italic group-hover:text-orange-500 transition-colors z-10">{plan.name}</h3>
                  {(plan as any).isCustom && (
                    <span className="text-[8px] font-black text-white bg-orange-500 px-2 py-1 rounded uppercase tracking-widest z-10">Vault</span>
                  )}
                </div>
                <p className="text-sm text-zinc-500 mb-6 italic leading-relaxed z-10 line-clamp-2">
                  {plan.description}
                </p>
                <div className="mt-auto space-y-4 relative z-10">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="bg-zinc-950 p-4 rounded-2xl border border-white/5">
                      <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">Cals</p>
                      <p className="text-lg font-black text-white">{plan.targetMacros.calories}</p>
                    </div>
                    <div className="bg-zinc-950 p-4 rounded-2xl border border-white/5">
                      <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">Protein</p>
                      <p className="text-lg font-black text-white">{plan.targetMacros.protein}g</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button 
                      onClick={() => {
                        setSelectedNutritionTemplate(plan);
                        setShowAssignModal(true);
                      }}
                      className="flex-1 px-4 py-3 bg-zinc-800 text-white rounded-xl font-black text-[10px] uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-orange-500 transition-all"
                    >
                      <Plus className="w-3.5 h-3.5" /> Assign
                    </button>
                    <button 
                      onClick={() => {
                         // When they click edit, we toggle to the client tab but with a "template mode"? 
                         // Or we just use a modal. Let's use the layout of the NutritionManager in a modal.
                         setEditingTemplate(plan);
                      }}
                      className="p-3 bg-zinc-950 border border-white/5 text-zinc-500 hover:text-white transition-all rounded-xl"
                      title="Edit Protocol in Vault"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    {profile?.role === 'admin' && (
                      <>
                        <button 
                          onClick={() => downloadAsWordDoc(plan, 'nutrition')}
                          className="p-3 bg-zinc-950 border border-white/5 text-zinc-500 hover:text-orange-500 transition-all rounded-xl flex items-center justify-center"
                          title="Download as Microsoft Word"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button 
                          onClick={() => handleExportToGoogleDoc(plan, 'nutrition')}
                          disabled={exportingId !== null}
                          className="p-3 bg-zinc-950 border border-white/5 text-zinc-500 hover:text-blue-400 transition-all rounded-xl flex items-center justify-center"
                          title="Export to Google Doc"
                        >
                          {exportingId === (plan.id || plan.name) ? (
                            <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
                          ) : (
                            <FileText className="w-4 h-4" />
                          )}
                        </button>
                      </>
                    )}
                    {plan.id && !NUTRITION_TEMPLATES.some(nt => nt.id === plan.id) && (
                      <button 
                        onClick={() => deleteNutritionTemplate(plan.id!)}
                        className="p-3 bg-zinc-950 border border-white/5 text-zinc-500 hover:text-red-500 transition-all rounded-xl"
                        title="Delete Protocol"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </>
    ) : (
      /* Master Exercise & Video Directory Tab */
      <div className="space-y-8">
        {/* Banner / Overview */}
        <div className="bg-gradient-to-br from-zinc-900 via-zinc-900/90 to-zinc-950 border border-zinc-800 rounded-[32px] p-8 md:p-10 relative overflow-hidden">
          <div className="absolute top-0 right-0 p-8 opacity-5">
            <PlaySquare className="w-48 h-48 text-orange-500" />
          </div>
          <div className="relative z-10 max-w-3xl space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-orange-500/10 border border-orange-500/20 text-orange-400 rounded-xl text-[10px] font-black uppercase tracking-widest">
              <Sparkles className="w-3.5 h-3.5" />
              Centralized Exercise Vault & Video Registry
            </div>
            <h3 className="text-2xl md:text-3xl font-black text-white tracking-tight">
              Master Exercise & Video Directory
            </h3>
            <p className="text-zinc-400 text-sm leading-relaxed">
              Every exercise imported from your Excel spreadsheets, custom templates, and curated programs is indexed here.
              When you generate or assign client plans, workouts automatically inherit these exact video links and coaching cues.
            </p>
          </div>

          {/* Quick Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-8 pt-8 border-t border-zinc-800/80">
            <div className="bg-zinc-950/60 border border-zinc-800/60 rounded-2xl p-4">
              <div className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Total Vault Exercises</div>
              <div className="text-2xl font-black text-white">{allVaultExercises.length}</div>
            </div>
            <div className="bg-zinc-950/60 border border-emerald-500/20 rounded-2xl p-4">
              <div className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider mb-1">Direct Demo Links</div>
              <div className="text-2xl font-black text-emerald-400">
                {allVaultExercises.filter(e => isDirectVideoLink(e.youtubeLink)).length}
              </div>
            </div>
            <div className="bg-zinc-950/60 border border-zinc-800/60 rounded-2xl p-4">
              <div className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">From Your Spreadsheets</div>
              <div className="text-2xl font-black text-orange-400">
                {allVaultExercises.filter(e => e.isCustom).length}
              </div>
            </div>
            <div className="bg-zinc-950/60 border border-zinc-800/60 rounded-2xl p-4">
              <div className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">Auto-Link Engine</div>
              <div className="text-2xl font-black text-white flex items-center gap-1.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                Active
              </div>
            </div>
          </div>
        </div>

        {/* Search & Filter Controls */}
        <div className="flex flex-col md:flex-row gap-4 items-stretch md:items-center justify-between">
          <div className="relative flex-1 max-w-lg">
            <Search className="w-4 h-4 text-zinc-500 absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search exercise name, biomechanical cue, or source sheet..."
              value={exerciseSearchQuery}
              onChange={(e) => setExerciseSearchQuery(e.target.value)}
              className="w-full pl-11 pr-10 py-3 bg-zinc-900 border border-zinc-800 rounded-2xl text-xs text-white placeholder:text-zinc-600 focus:border-orange-500 outline-none transition-all"
            />
            {exerciseSearchQuery && (
              <button
                onClick={() => setExerciseSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Filter Chips */}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setExerciseFilter('all')}
              className={cn(
                "px-4 py-2 rounded-xl text-xs font-bold transition-all",
                exerciseFilter === 'all'
                  ? "bg-zinc-100 text-zinc-950"
                  : "bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white"
              )}
            >
              All ({allVaultExercises.length})
            </button>
            <button
              onClick={() => setExerciseFilter('has_video')}
              className={cn(
                "px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5",
                exerciseFilter === 'has_video'
                  ? "bg-emerald-500 text-white"
                  : "bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-emerald-400"
              )}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Has Video ({allVaultExercises.filter(e => isDirectVideoLink(e.youtubeLink)).length})
            </button>
            <button
              onClick={() => setExerciseFilter('missing_video')}
              className={cn(
                "px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5",
                exerciseFilter === 'missing_video'
                  ? "bg-amber-500 text-zinc-950"
                  : "bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400"
              )}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              Needs Video ({allVaultExercises.filter(e => !isDirectVideoLink(e.youtubeLink)).length})
            </button>
            <button
              onClick={() => setExerciseFilter('custom_only')}
              className={cn(
                "px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5",
                exerciseFilter === 'custom_only'
                  ? "bg-orange-500 text-white"
                  : "bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-orange-400"
              )}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              From Spreadsheets ({allVaultExercises.filter(e => e.isCustom).length})
            </button>
          </div>
        </div>

        {/* Exercises Grid */}
        {filteredVaultExercises.length === 0 ? (
          <div className="bg-zinc-900/50 border border-zinc-800 rounded-3xl p-16 text-center space-y-3">
            <Search className="w-12 h-12 text-zinc-700 mx-auto" />
            <h4 className="text-base font-bold text-white">No matching exercises found</h4>
            <p className="text-xs text-zinc-500 max-w-sm mx-auto">
              Try adjusting your search query or filter settings.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filteredVaultExercises.map((item, idx) => {
              const hasDirectLink = isDirectVideoLink(item.youtubeLink);
              const ytId = getYouTubeId(item.youtubeLink);

              return (
                <div
                  key={`${item.id || item.name}-${idx}`}
                  className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 flex flex-col justify-between hover:border-zinc-700 transition-all group"
                >
                  <div className="space-y-4">
                    {/* Top Row: Block & Source */}
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {item.block && (
                          <span className="px-2.5 py-1 bg-zinc-950 border border-zinc-800 text-zinc-400 rounded-lg text-[10px] font-bold">
                            {item.block}
                          </span>
                        )}
                        {item.isCustom ? (
                          <span className="px-2.5 py-1 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-lg text-[10px] font-bold flex items-center gap-1">
                            <FileSpreadsheet className="w-3 h-3" />
                            {item.sourceName}
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 bg-zinc-950 border border-zinc-800 text-zinc-500 rounded-lg text-[10px] font-bold flex items-center gap-1">
                            <BookOpen className="w-3 h-3" />
                            {item.sourceName}
                          </span>
                        )}
                      </div>

                      {/* Video status indicator */}
                      {hasDirectLink ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                          <CheckCircle2 className="w-3 h-3" />
                          Demo Linked
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                          <HelpCircle className="w-3 h-3" />
                          Search Fallback
                        </span>
                      )}
                    </div>

                    {/* Exercise Name */}
                    <div>
                      <h4 className="text-base font-bold text-white group-hover:text-orange-400 transition-colors">
                        {item.name}
                      </h4>
                      <div className="flex items-center gap-3 text-xs text-zinc-500 mt-1 font-mono">
                        <span>{item.sets} sets</span>
                        <span>•</span>
                        <span>{item.reps} reps</span>
                        {item.rest && (
                          <>
                            <span>•</span>
                            <span>{item.rest} rest</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Coaching Notes / Biomechanical Cues */}
                    {item.coachNote && (
                      <div className="p-3 bg-zinc-950 border border-zinc-800/80 rounded-2xl">
                        <div className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1 flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-orange-400" />
                          Coaching Cues & Notes
                        </div>
                        <p className="text-xs text-zinc-300 leading-relaxed line-clamp-3">
                          {item.coachNote}
                        </p>
                      </div>
                    )}

                    {/* Video Link Display */}
                    {hasDirectLink && (
                      <div className="text-[11px] text-zinc-500 truncate font-mono bg-zinc-950/50 px-3 py-1.5 rounded-xl border border-zinc-800/50">
                        {item.youtubeLink}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 mt-5 pt-4 border-t border-zinc-800/80">
                    {hasDirectLink ? (
                      <>
                        <button
                          onClick={() => setPreviewVideoItem(item)}
                          className="flex-1 py-2.5 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all shadow-lg shadow-orange-500/10"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          Watch Demo
                        </button>
                        <button
                          onClick={() => {
                            setEditingExerciseItem(item);
                            setEditingExerciseUrl(item.youtubeLink);
                          }}
                          className="p-2.5 bg-zinc-950 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 rounded-xl transition-all"
                          title="Edit Demo Link"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => {
                            setEditingExerciseItem(item);
                            setEditingExerciseUrl('');
                          }}
                          className="flex-1 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all"
                        >
                          <LinkIcon className="w-3.5 h-3.5 text-orange-400" />
                          Add Video URL
                        </button>
                        <button
                          onClick={() => {
                            openVideoSearchModal({
                              exerciseName: item.name,
                              currentUrl: item.youtubeLink,
                              onSelect: (newUrl) => {
                                setEditingExerciseItem(item);
                                setEditingExerciseUrl(newUrl);
                              }
                            });
                          }}
                          className="p-2.5 bg-zinc-950 hover:bg-zinc-800 text-zinc-400 hover:text-orange-400 border border-zinc-800 rounded-xl transition-all"
                          title="Search YouTube"
                        >
                          <Search className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    )}

      {/* Video Preview Modal */}
      <AnimatePresence>
        {previewVideoItem && (
          <div className="fixed inset-0 z-[350] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setPreviewVideoItem(null)}
              className="absolute inset-0 bg-black/90 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-3xl bg-zinc-950 border border-zinc-800 rounded-[32px] shadow-2xl overflow-hidden z-10"
            >
              <div className="p-6 border-b border-zinc-800 flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-white">{previewVideoItem.name}</h3>
                  <p className="text-xs text-zinc-500">Source: {previewVideoItem.sourceName}</p>
                </div>
                <button
                  onClick={() => setPreviewVideoItem(null)}
                  className="p-2 text-zinc-500 hover:text-white rounded-xl bg-zinc-900 border border-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                {getYouTubeId(previewVideoItem.youtubeLink) ? (
                  <div className="relative aspect-video rounded-2xl overflow-hidden border border-zinc-800 bg-black">
                    <iframe
                      className="absolute inset-0 w-full h-full"
                      src={`https://www.youtube.com/embed/${getYouTubeId(previewVideoItem.youtubeLink)}?autoplay=1`}
                      title={previewVideoItem.name}
                      frameBorder="0"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                ) : (
                  <div className="p-8 text-center bg-zinc-900/50 rounded-2xl border border-zinc-800 space-y-4">
                    <Video className="w-12 h-12 text-orange-500 mx-auto" />
                    <div>
                      <p className="text-sm font-bold text-white">External Video Link</p>
                      <p className="text-xs text-zinc-400 mt-1 font-mono break-all">{previewVideoItem.youtubeLink}</p>
                    </div>
                    <a
                      href={previewVideoItem.youtubeLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-6 py-3 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-xs font-bold transition-all shadow-lg shadow-orange-500/20"
                    >
                      Open Video in New Tab
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}

                {previewVideoItem.coachNote && (
                  <div className="p-4 bg-zinc-900 border border-zinc-800 rounded-2xl">
                    <div className="text-[10px] font-bold text-orange-400 uppercase tracking-widest mb-1">
                      Coaching Instructions
                    </div>
                    <p className="text-xs text-zinc-300 leading-relaxed">{previewVideoItem.coachNote}</p>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Video Link Modal */}
      <AnimatePresence>
        {editingExerciseItem && (
          <div className="fixed inset-0 z-[350] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingExerciseItem(null)}
              className="absolute inset-0 bg-black/90 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-lg bg-zinc-950 border border-zinc-800 rounded-[32px] shadow-2xl p-6 z-10 space-y-6"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-white">Edit Demo Video Link</h3>
                  <p className="text-xs text-zinc-500">{editingExerciseItem.name}</p>
                </div>
                <button
                  onClick={() => setEditingExerciseItem(null)}
                  className="p-2 text-zinc-500 hover:text-white rounded-xl bg-zinc-900 border border-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3">
                <label className="text-xs font-bold text-zinc-400 block">
                  Video URL (YouTube, Vimeo, Google Drive, Loom, etc.)
                </label>
                <div className="relative">
                  <LinkIcon className="w-4 h-4 text-zinc-500 absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    value={editingExerciseUrl}
                    onChange={(e) => setEditingExerciseUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                    className="w-full pl-11 pr-4 py-3 bg-zinc-900 border border-zinc-800 rounded-2xl text-xs text-white placeholder:text-zinc-600 focus:border-orange-500 outline-none transition-all font-mono"
                  />
                </div>
                <p className="text-[11px] text-zinc-500">
                  Saving this link will update the exercise across your custom Vault templates and auto-enrich any workouts created for clients.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <button
                  onClick={() => setEditingExerciseItem(null)}
                  className="flex-1 py-3 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 rounded-xl text-xs font-bold transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveCustomExerciseUrl}
                  disabled={isSavingExerciseUrl || !editingExerciseUrl.trim()}
                  className="flex-1 py-3 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-lg shadow-orange-500/20"
                >
                  {isSavingExerciseUrl ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    'Save Video Link'
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Paste Modal */}
      <AnimatePresence>
        {showPasteModal && (
          <div className="fixed inset-0 z-[300] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowPasteModal(false)}
              className="absolute inset-0 bg-black/90 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-2xl bg-zinc-950 border border-white/10 rounded-[40px] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-white/5 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="p-3 bg-orange-500 rounded-2xl text-white">
                    <Sparkles className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-xl font-black uppercase tracking-tight">
                      Paste {pasteType === 'workout' ? 'Workout Program' : 'Nutrition Protocol'}
                    </h3>
                    <p className="text-zinc-500 text-[10px] font-bold uppercase tracking-widest">Nik's AI will parse your raw data</p>
                  </div>
                </div>
                <button 
                  onClick={() => setShowPasteModal(false)}
                  className="p-3 bg-zinc-900 text-zinc-500 hover:text-white rounded-2xl transition-all"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="p-8 space-y-6">
                <div className="space-y-4">
                  <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest px-2">Raw Text or JSON Content</label>
                  <textarea
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder={`Paste your ${pasteType} details here...`}
                    className="w-full h-64 bg-zinc-900 border border-white/5 rounded-3xl p-6 text-zinc-300 placeholder:text-zinc-700 focus:outline-none focus:border-orange-500/50 transition-all font-mono text-xs"
                  />
                </div>

                <div className="flex gap-4">
                  <button
                    onClick={() => setShowPasteModal(false)}
                    className="flex-1 py-4 bg-zinc-900 text-zinc-500 font-bold rounded-2xl hover:bg-zinc-800 transition-all uppercase text-xs tracking-widest"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={async () => {
                      if (!pastedText.trim()) return;
                      const textToProcess = pastedText;
                      setPastedText('');
                      setShowPasteModal(false);
                      if (pasteType === 'workout') {
                        await handleTextPaste(textToProcess);
                      } else {
                        await handleNutritionTextPaste(textToProcess);
                      }
                    }}
                    disabled={!pastedText.trim() || parsingFile}
                    className="flex-[2] py-4 bg-orange-500 text-white font-black rounded-2xl hover:bg-orange-600 transition-all flex items-center justify-center gap-3 shadow-xl shadow-orange-500/20 uppercase text-xs tracking-widest disabled:opacity-50"
                  >
                    {parsingFile ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <Zap className="w-5 h-5" />
                    )}
                    Generate Strategy
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Message Templates Section */}
      <section className="space-y-6 pt-12 border-t border-zinc-800">
        <MessageTemplatesManager showToast={showToast} />
      </section>

      {/* Nutrition Plan Assignment Modal */}
      <AnimatePresence>
        {selectedNutritionTemplate && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedNutritionTemplate(null)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-2xl bg-zinc-900 border border-zinc-800 rounded-[40px] shadow-2xl p-10 space-y-8"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-3xl font-black uppercase tracking-tight italic">Deploy Protocol</h3>
                  <p className="text-zinc-400 font-medium mt-1">Assigning "{selectedNutritionTemplate.name}" to client.</p>
                </div>
                <button 
                  onClick={() => setSelectedNutritionTemplate(null)}
                  className="p-3 bg-zinc-950 border border-zinc-800 rounded-2xl hover:border-orange-500 transition-all group"
                >
                  <X className="w-5 h-5 text-zinc-500 group-hover:text-white" />
                </button>
              </div>

              <div className="space-y-6">
                <div className="space-y-3">
                  <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest ml-2 italic">Target Athlete</label>
                  <div className="relative">
                    <Users className="absolute left-5 top-1/2 -translate-y-1/2 w-5 h-5 text-zinc-600" />
                    <select 
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl pl-14 pr-5 py-5 text-sm outline-none focus:ring-2 focus:ring-orange-500 transition-all appearance-none cursor-pointer"
                      onChange={(e) => setSelectedClient(clients.find(c => c.uid === e.target.value) || null)}
                      value={selectedClient?.uid || ''}
                    >
                      <option value="">Select athlete from roster...</option>
                      {clients.map(c => (
                        <option key={c.uid} value={c.uid}>{c.displayName || c.email}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="bg-zinc-950 border border-zinc-800 rounded-[32px] p-6 space-y-4">
                  <h4 className="text-xs font-black text-white uppercase tracking-widest italic flex items-center gap-2">
                    <Utensils className="w-3.5 h-3.5 text-orange-500" />
                    Protocol Summary
                  </h4>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-4 bg-zinc-900 rounded-2xl border border-white/5">
                      <p className="text-[9px] font-black text-zinc-600 uppercase tracking-widest mb-1 font-sans">Daily Goal</p>
                      <p className="text-lg font-black text-white font-mono">{selectedNutritionTemplate.targetMacros.calories} kcal</p>
                    </div>
                    <div className="p-4 bg-zinc-900 rounded-2xl border border-white/5">
                      <p className="text-[9px] font-black text-zinc-600 uppercase tracking-widest mb-1 font-sans">Protein Target</p>
                      <p className="text-lg font-black text-white font-mono">{selectedNutritionTemplate.targetMacros.protein}g</p>
                    </div>
                  </div>
                  <div className="px-2">
                    <p className="text-xs text-zinc-500 italic leading-relaxed">
                      This will replace the client's current active nutrition plan. All meal schedules and guidelines will be transferred automatically.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex gap-4 pt-4">
                <button
                  onClick={() => setSelectedNutritionTemplate(null)}
                  className="flex-1 py-5 border border-zinc-800 rounded-2xl font-black text-[10px] uppercase tracking-widest text-zinc-500 hover:bg-zinc-800 transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleAssignNutrition}
                  disabled={assigning || !selectedClient}
                  className="flex-[2] py-5 bg-orange-500 text-white rounded-2xl font-black text-[10px] uppercase tracking-widest shadow-xl shadow-orange-500/20 hover:bg-orange-600 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {assigning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Confirm Deployment
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {editingTemplate && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingTemplate(null)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-5xl bg-zinc-900 border border-zinc-800 rounded-[40px] shadow-2xl p-10 space-y-8 overflow-y-auto max-h-[90vh] custom-scrollbar"
            >
               <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-3xl font-black uppercase tracking-tight italic">Vault Protocol Editor</h3>
                  <p className="text-zinc-400 font-medium mt-1">Refining master nutrition strategy: {editingTemplate.name}</p>
                </div>
                <button 
                  onClick={() => setEditingTemplate(null)}
                  className="p-3 bg-zinc-950 border border-zinc-800 rounded-2xl hover:border-orange-500 transition-all group"
                >
                  <X className="w-5 h-5 text-zinc-500 group-hover:text-white" />
                </button>
              </div>

              <NutritionManager 
                template={editingTemplate} 
                showToast={showToast}
                onSaveTemplate={() => setEditingTemplate(null)}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showProgramModal && selectedProgram && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowProgramModal(false)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-5xl bg-zinc-900 border border-zinc-800 rounded-[40px] shadow-2xl p-10 space-y-8 overflow-y-auto max-h-[90vh] custom-scrollbar"
            >
              <div className="flex items-center justify-between">
                <div className="space-y-2 flex-1">
                  {isEditingTemplate ? (
                    <div className="space-y-4">
                      <input 
                        className="text-3xl font-black uppercase tracking-tight bg-transparent border-b border-zinc-800 focus:border-orange-500 outline-none w-full"
                        value={editingTemplateName}
                        onChange={(e) => setEditingTemplateName(e.target.value)}
                        placeholder="Template Name"
                      />
                      <div className="flex gap-4">
                        <input 
                          className="text-xs font-bold text-orange-500 uppercase tracking-widest bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1 outline-none focus:ring-1 focus:ring-orange-500"
                          value={editingTemplateCategory}
                          onChange={(e) => setEditingTemplateCategory(e.target.value)}
                          placeholder="Category"
                        />
                      </div>
                    </div>
                  ) : (
                    <>
                      <h3 className="text-3xl font-black uppercase tracking-tight">Schedule Program</h3>
                      <p className="text-zinc-400 font-medium">Assigning "{selectedProgram.name}" to client calendar.</p>
                    </>
                  )}
                </div>
                <button 
                  onClick={() => {
                    setShowProgramModal(false);
                    setIsEditingTemplate(false);
                  }}
                  className="p-2 hover:bg-zinc-800 rounded-full transition-colors ml-4"
                >
                  <X className="w-6 h-6 text-zinc-500" />
                </button>
              </div>

              {isEditingTemplate && (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Description</label>
                  <textarea 
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 transition-all min-h-[80px] resize-none"
                    value={editingTemplateDescription}
                    onChange={(e) => setEditingTemplateDescription(e.target.value)}
                    placeholder="Describe the goals and structure of this program..."
                  />
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
                <div className="lg:col-span-4 space-y-6">
                  {!isEditingTemplate && (
                    <div className="space-y-3">
                      <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">1. Select Client</label>
                      <select 
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 transition-all"
                        onChange={(e) => setSelectedClient(clients.find(c => c.uid === e.target.value) || null)}
                        value={selectedClient?.uid || ''}
                      >
                        <option value="">Select a client...</option>
                        {clients.map(c => (
                          <option key={c.uid} value={c.uid}>{c.displayName || c.email}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="space-y-3">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">
                      {isEditingTemplate ? 'Program Structure' : '2. Schedule & Days'}
                    </label>
                    <div className="space-y-3 max-h-[400px] overflow-y-auto pr-2 custom-scrollbar">
                      {selectedProgram.weeks?.[0]?.days?.map((day, i) => (
                        <div 
                          key={i} 
                          onClick={() => setActiveEditingDay(i)}
                          className={cn(
                            "w-full text-left bg-zinc-950 border rounded-2xl p-4 transition-all group cursor-pointer",
                            activeEditingDay === i ? "border-orange-500 ring-1 ring-orange-500" : "border-zinc-800 hover:border-zinc-700"
                          )}
                        >
                          <div className="flex items-center justify-between mb-2">
                            {isEditingTemplate ? (
                              <input 
                                className="text-[10px] font-bold uppercase tracking-widest bg-transparent border-b border-zinc-800 focus:border-orange-500 outline-none flex-1 mr-4"
                                value={day.label}
                                onChange={(e) => {
                                  const newWeeks = [...selectedProgram.weeks];
                                  newWeeks[0].days[i].label = e.target.value;
                                  setSelectedProgram({...selectedProgram, weeks: newWeeks});
                                }}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : (
                              <span className={cn(
                                "text-[10px] font-bold uppercase tracking-widest",
                                activeEditingDay === i ? "text-orange-500" : "text-zinc-500"
                              )}>{day.label}</span>
                            )}
                            <div className="flex items-center gap-2">
                              <div className="flex flex-col gap-1 mr-1">
                                <button 
                                  onClick={(e) => { e.stopPropagation(); moveDay(i, 'up'); }}
                                  disabled={i === 0}
                                  className="p-1 text-zinc-600 hover:text-orange-500 disabled:opacity-20 transition-colors"
                                  title="Move Day Up"
                                >
                                  <ChevronUp className="w-3 h-3" />
                                </button>
                                <button 
                                  onClick={(e) => { e.stopPropagation(); moveDay(i, 'down'); }}
                                  disabled={i === (selectedProgram.weeks[0].days || []).length - 1}
                                  className="p-1 text-zinc-600 hover:text-orange-500 disabled:opacity-20 transition-colors"
                                  title="Move Day Down"
                                >
                                  <ChevronDown className="w-3 h-3" />
                                </button>
                              </div>
                              <span className="text-[10px] text-zinc-600 font-bold">Day {i + 1}</span>
                              {activeEditingDay === i && <div className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-pulse" />}
                              {isEditingTemplate && (
                                <button 
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const newWeeks = [...selectedProgram.weeks];
                                    newWeeks[0].days.splice(i, 1);
                                    // Re-index days
                                    newWeeks[0].days.forEach((d, idx) => d.dayNumber = idx + 1);
                                    setSelectedProgram({...selectedProgram, weeks: newWeeks});
                                    if (activeEditingDay === i) setActiveEditingDay(null);
                                  }}
                                  className="p-1 text-zinc-600 hover:text-red-500 transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                          {!isEditingTemplate && (
                            <div className="flex items-center gap-2">
                              <Calendar className="w-3 h-3 text-zinc-600" />
                              <input 
                                type="date"
                                className="bg-transparent text-xs font-bold text-zinc-300 outline-none w-full"
                                value={programDates[i] || ''}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setProgramDates(prev => ({ ...prev, [i]: e.target.value }))}
                              />
                            </div>
                          )}
                          <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-500 font-bold">
                            <BookOpen className="w-3 h-3" />
                            {programWorkoutsDraft[i]?.length || 0} Exercises
                          </div>
                        </div>
                      ))}
                      {isEditingTemplate && (
                        <button 
                          onClick={() => {
                            const newWeeks = [...selectedProgram.weeks];
                            const newDayNum = (newWeeks[0].days || []).length + 1;
                            newWeeks[0].days.push({ dayNumber: newDayNum, label: `Day ${newDayNum}`, exercises: [] });
                            setSelectedProgram({...selectedProgram, weeks: newWeeks});
                            setProgramWorkoutsDraft(prev => ({ ...prev, [newDayNum - 1]: [] }));
                          }}
                          className="w-full py-4 border border-dashed border-zinc-800 rounded-2xl text-zinc-500 hover:text-white hover:border-zinc-700 transition-all flex items-center justify-center gap-2 text-xs font-bold"
                        >
                          <Plus className="w-4 h-4" />
                          Add Day to Program
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-8 bg-zinc-950 border border-zinc-800 rounded-[32px] overflow-hidden flex flex-col min-h-[500px]">
                  {activeEditingDay !== null ? (
                    <div className="flex flex-col h-full">
                      <div className="p-6 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/30">
                        <div>
                          <h4 className="font-bold text-lg text-white">
                            Customize: {selectedProgram.weeks?.[0]?.days?.[activeEditingDay]?.label}
                          </h4>
                          <p className="text-xs text-zinc-500 font-bold uppercase tracking-widest">Workout Day {activeEditingDay + 1}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleAutoLinkDraftDay(activeEditingDay)}
                            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-500/20 rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all"
                            title="Auto-match exercise demo videos from Vault"
                          >
                            <Wand2 className="w-3.5 h-3.5" />
                            Auto-Link Vault
                          </button>
                          <button 
                            onClick={() => setActiveEditingDay(null)}
                            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all"
                          >
                            Back to Summary
                          </button>
                        </div>
                      </div>
                      
                      <div className="flex-1 overflow-y-auto p-6 space-y-4 custom-scrollbar">
                        {programWorkoutsDraft[activeEditingDay]?.map((ex, exIdx) => (
                          <div key={exIdx} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-4">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-3 flex-1">
                                <div className="w-6 h-6 rounded-full bg-zinc-800 flex items-center justify-center text-[10px] font-bold text-zinc-500">
                                  {exIdx + 1}
                                </div>
                                <div className="flex-1">
                                  <ExerciseAutocompleteInput
                                    value={ex.name}
                                    onChange={(name) => updateDraftExercise(activeEditingDay, exIdx, 'name', name)}
                                    onSelectVaultItem={(vaultItem) => {
                                      updateDraftExercise(activeEditingDay, exIdx, 'name', vaultItem.name);
                                      if (vaultItem.youtubeLink) updateDraftExercise(activeEditingDay, exIdx, 'youtubeLink', vaultItem.youtubeLink);
                                      if (vaultItem.sets) updateDraftExercise(activeEditingDay, exIdx, 'sets', vaultItem.sets);
                                      if (vaultItem.reps) updateDraftExercise(activeEditingDay, exIdx, 'reps', vaultItem.reps);
                                      if (vaultItem.weight) updateDraftExercise(activeEditingDay, exIdx, 'weight', vaultItem.weight);
                                      if (vaultItem.rest) updateDraftExercise(activeEditingDay, exIdx, 'rest', vaultItem.rest);
                                      if (vaultItem.coachNote) updateDraftExercise(activeEditingDay, exIdx, 'coachNote', vaultItem.coachNote);
                                      if (vaultItem.block) updateDraftExercise(activeEditingDay, exIdx, 'block', vaultItem.block);
                                    }}
                                    vaultExercises={allVaultExercises}
                                    hasVideoLink={isDirectVideoLink(ex.youtubeLink)}
                                    placeholder="Exercise name (select from Library or type custom)..."
                                  />
                                </div>
                              </div>
                              <div className="flex items-center gap-1 mr-2">
                                <button
                                  onClick={() => moveDraftExercise(activeEditingDay, exIdx, 'up')}
                                  disabled={exIdx === 0}
                                  className="p-1.5 text-zinc-600 hover:text-orange-500 disabled:opacity-20 transition-colors"
                                >
                                  <ChevronUp className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => moveDraftExercise(activeEditingDay, exIdx, 'down')}
                                  disabled={exIdx === (programWorkoutsDraft[activeEditingDay]?.length || 0) - 1}
                                  className="p-1.5 text-zinc-600 hover:text-orange-500 disabled:opacity-20 transition-colors"
                                >
                                  <ChevronDown className="w-4 h-4" />
                                </button>
                              </div>
                              <button 
                                onClick={() => removeDraftExercise(activeEditingDay, exIdx)}
                                className="p-2 text-zinc-600 hover:text-red-500 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                            
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                              <div className="space-y-1">
                                <label className="text-[9px] text-zinc-600 uppercase font-bold">Sets</label>
                                <input 
                                  type="number"
                                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                                  value={ex.sets}
                                  onChange={(e) => updateDraftExercise(activeEditingDay, exIdx, 'sets', parseInt(e.target.value))}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[9px] text-zinc-600 uppercase font-bold">Reps</label>
                                <input 
                                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                                  value={ex.reps}
                                  onChange={(e) => updateDraftExercise(activeEditingDay, exIdx, 'reps', e.target.value)}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[9px] text-zinc-600 uppercase font-bold">Weight</label>
                                <input 
                                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                                  value={ex.weight}
                                  placeholder="kg/lb"
                                  onChange={(e) => updateDraftExercise(activeEditingDay, exIdx, 'weight', e.target.value)}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[9px] text-zinc-600 uppercase font-bold">Rest</label>
                                <input 
                                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                                  value={ex.rest}
                                  placeholder="60s"
                                  onChange={(e) => updateDraftExercise(activeEditingDay, exIdx, 'rest', e.target.value)}
                                />
                              </div>
                            </div>

                            <div className="space-y-3">
                              <div className="space-y-1">
                                <label className="text-[9px] text-zinc-600 uppercase font-bold">YouTube Video Link</label>
                                <div className="flex gap-2">
                                  <div className="relative flex-1">
                                    <Youtube className="absolute left-3 top-1/2 -translate-y-1/2 w-3 h-3 text-zinc-500" />
                                    <input 
                                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                                      value={ex.youtubeLink}
                                      placeholder="YouTube video or Shorts URL..."
                                      onChange={(e) => updateDraftExercise(activeEditingDay, exIdx, 'youtubeLink', e.target.value)}
                                    />
                                  </div>
                                  <button
                                    onClick={() => openVideoSearchModal({
                                      exerciseName: ex.name,
                                      currentUrl: ex.youtubeLink || '',
                                      onSelect: (url) => updateDraftExercise(activeEditingDay, exIdx, 'youtubeLink', url)
                                    })}
                                    type="button"
                                    className="p-1.5 bg-zinc-950 border border-zinc-800 rounded-lg hover:text-orange-500 hover:border-orange-500/30 transition-all text-xs flex items-center justify-center text-zinc-400 shrink-0"
                                    title="Search relevant exercise videos on YouTube"
                                  >
                                    <Search className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                              
                              {ex.youtubeLink && getYouTubeId(ex.youtubeLink) && (
                                <div className="relative aspect-video rounded-xl overflow-hidden border border-zinc-800 bg-zinc-950">
                                  <iframe
                                    className="absolute inset-0 w-full h-full"
                                    src={`https://www.youtube.com/embed/${getYouTubeId(ex.youtubeLink)}`}
                                    title="YouTube video player"
                                    frameBorder="0"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                  />
                                </div>
                              )}

                              {/* Voice Instruction Recording/Playback */}
                              <div className="mt-2">
                                <VoiceNoteRecorder
                                  voiceNote={ex.voiceNote}
                                  onSave={(base64) => updateDraftExercise(activeEditingDay, exIdx, 'voiceNote', base64)}
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                        
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <button 
                            onClick={() => addDraftExercise(activeEditingDay)}
                            className="py-3.5 border border-dashed border-zinc-800 rounded-2xl text-zinc-400 hover:text-white hover:border-zinc-700 transition-all flex items-center justify-center gap-2 text-xs font-bold"
                          >
                            <Plus className="w-4 h-4 text-zinc-500 group-hover:text-white" />
                            Add Exercise
                          </button>
                          <button 
                            onClick={() => handleAutoLinkDraftDay(activeEditingDay)}
                            className="py-3.5 border border-emerald-500/20 bg-emerald-500/5 hover:bg-emerald-500/10 rounded-2xl text-emerald-400 hover:text-emerald-300 transition-all flex items-center justify-center gap-2 text-xs font-black uppercase tracking-widest"
                          >
                            <Wand2 className="w-4 h-4" />
                            Auto-Link Vault
                          </button>
                          <button 
                            onClick={() => {
                              // Pre-populate source dropdown if empty
                              setProgSelectedSrcId('');
                              setProgSelectedSrcDayIdx(0);
                              setShowProgramAddExerciseModal(true);
                            }}
                            className="py-3.5 border border-orange-500/20 bg-orange-500/5 hover:bg-orange-500/10 rounded-2xl text-orange-500 hover:text-orange-400 transition-all flex items-center justify-center gap-2 text-xs font-black uppercase tracking-widest"
                          >
                            <Copy className="w-4 h-4" />
                            Copy From Vault
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full p-12 text-center space-y-6">
                      <div className="p-6 bg-zinc-900 rounded-full border border-zinc-800">
                        <Edit2 className="w-12 h-12 text-zinc-700" />
                      </div>
                      <div className="max-w-xs">
                        <h4 className="font-bold text-xl mb-2">Customize Exercises</h4>
                        <p className="text-sm text-zinc-500 leading-relaxed">
                          Select a day from the left to review and customize the exercises before assigning them to the client's calendar.
                        </p>
                      </div>
                      <div className="flex flex-wrap justify-center gap-2">
                        {selectedProgram.weeks?.[0]?.days?.map((_, i) => (
                          <button 
                            key={i}
                            onClick={() => setActiveEditingDay(i)}
                            className="px-4 py-2 bg-zinc-900 border border-zinc-800 rounded-xl text-[10px] font-bold uppercase hover:border-orange-500/50 transition-all"
                          >
                            Day {i + 1}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex gap-4 pt-4 border-t border-zinc-800">
                <button
                  onClick={() => {
                    setShowProgramModal(false);
                    setIsEditingTemplate(false);
                  }}
                  className="flex-1 py-4 border border-zinc-800 rounded-2xl font-bold text-zinc-400 hover:bg-zinc-800 transition-all"
                >
                  Cancel
                </button>
                {isEditingTemplate ? (
                  <button
                    onClick={handleSaveTemplateChanges}
                    disabled={savingTemplate || !editingTemplateName}
                    className="flex-[2] bg-purple-600 text-white font-bold py-4 rounded-2xl hover:bg-purple-700 disabled:opacity-50 transition-all shadow-xl shadow-purple-500/20 flex items-center justify-center gap-2"
                  >
                    {savingTemplate ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
                    {savingTemplate ? 'Saving...' : 'Save Template Changes'}
                  </button>
                ) : (
                  <button
                    onClick={handleAssignProgram}
                    disabled={assigning || !selectedClient}
                    className="flex-[2] bg-orange-500 text-white font-bold py-4 rounded-2xl hover:bg-orange-600 disabled:opacity-50 transition-all shadow-xl shadow-orange-500/20 flex items-center justify-center gap-2"
                  >
                    {assigning ? <Loader2 className="w-5 h-5 animate-spin" /> : <Calendar className="w-5 h-5" />}
                    {assigning ? 'Scheduling...' : 'Confirm & Assign Program'}
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Single Assign Modal (Existing) */}
      <AnimatePresence>
        {showAssignModal && selectedTemplate && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAssignModal(false)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl p-8 space-y-6"
            >
              <div className="space-y-2">
                <h3 className="text-2xl font-bold">Assign Single Workout</h3>
                <p className="text-zinc-400">Assigning "{selectedTemplate.name}"</p>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">Select Client</label>
                  <select 
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                    onChange={(e) => setSelectedClient(clients.find(c => c.uid === e.target.value) || null)}
                    value={selectedClient?.uid || ''}
                  >
                    <option value="">Select a client...</option>
                    {clients.map(c => (
                      <option key={c.uid} value={c.uid}>{c.displayName || c.email}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">Schedule Date</label>
                  <input 
                    type="date"
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                    value={assignDate}
                    onChange={(e) => setAssignDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  onClick={() => setShowAssignModal(false)}
                  className="flex-1 py-4 border border-zinc-800 rounded-2xl font-bold text-zinc-400 hover:bg-zinc-800 transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleAssignSingle}
                  disabled={assigning || !selectedClient}
                  className="flex-1 bg-orange-500 text-white font-bold py-4 rounded-2xl hover:bg-orange-600 disabled:opacity-50 transition-all shadow-lg shadow-orange-500/20 flex items-center justify-center gap-2"
                >
                  {assigning ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                  Assign
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Clone Exercises from vault into active Program Day */}
      <AnimatePresence>
        {showProgramAddExerciseModal && activeEditingDay !== null && (
          <div className="fixed inset-0 z-[250] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowProgramAddExerciseModal(false)}
              className="absolute inset-0 bg-black/95 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="relative w-full max-w-4xl bg-zinc-900 border border-zinc-800 rounded-[36px] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
            >
              {/* Header */}
              <div className="p-8 border-b border-zinc-800 bg-zinc-950/40 flex items-center justify-between">
                <div className="space-y-1">
                  <h3 className="font-black text-xl uppercase italic tracking-tighter text-white flex items-center gap-3">
                    <Copy className="w-5 h-5 text-orange-500" />
                    Clone Exercises <span className="text-zinc-500">Into Program</span>
                  </h3>
                  <p className="text-[10px] text-zinc-500 uppercase tracking-widest font-black">
                    Copy any custom workout, curated static templates, or multi-day split day exercise with video links intact.
                  </p>
                </div>
                <button
                  onClick={() => setShowProgramAddExerciseModal(false)}
                  className="p-2.5 bg-zinc-950 rounded-xl text-zinc-500 hover:text-white transition-all border border-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Source Tab Chooser */}
              <div className="px-8 pt-5 pb-3 border-b border-zinc-800 bg-zinc-950/20 flex flex-wrap gap-4 items-center justify-between">
                <div className="flex flex-wrap gap-2 p-1 bg-zinc-950 border border-zinc-850 rounded-2xl w-fit">
                  <button
                    onClick={() => {
                      setProgVaultTab('custom');
                      setProgSelectedSrcId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      progVaultTab === 'custom' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    My Workouts
                  </button>
                  <button
                    onClick={() => {
                      setProgVaultTab('curated');
                      setProgSelectedSrcId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      progVaultTab === 'curated' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    Curated Classics
                  </button>
                  <button
                    onClick={() => {
                      setProgVaultTab('programs');
                      setProgSelectedSrcId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      progVaultTab === 'programs' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    Programs & Splits
                  </button>
                </div>
                
                <span className="text-[10px] font-mono font-black text-zinc-600 uppercase tracking-widest">
                  Target: {selectedProgram.name} • {selectedProgram.weeks?.[0]?.days?.[activeEditingDay]?.label || `Day ${activeEditingDay + 1}`}
                </span>
              </div>

              {/* Main Body */}
              <div className="flex-1 overflow-y-auto p-8 space-y-6 min-h-0 custom-scrollbar">
                
                {/* Select Protocol Dropdown */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Select Source Template</label>
                  {progVaultTab === 'custom' && (
                    <select
                      value={progSelectedSrcId}
                      onChange={(e) => {
                        setProgSelectedSrcId(e.target.value);
                        setProgSelectedSrcDayIdx(0);
                      }}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 text-white font-semibold transition-all"
                    >
                      <option value="">Choose Workout Template...</option>
                      {templates.map(t => (
                        <option key={t.id} value={t.id}>{t.name} ({t.exercises?.length || 0} exercises)</option>
                      ))}
                    </select>
                  )}

                  {progVaultTab === 'curated' && (
                    <select
                      value={progSelectedSrcId}
                      onChange={(e) => {
                        setProgSelectedSrcId(e.target.value);
                        setProgSelectedSrcDayIdx(0);
                      }}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 text-white font-semibold transition-all"
                    >
                      <option value="">Choose Classics Template...</option>
                      {WORKOUT_TEMPLATES.map(t => (
                        <option key={t.id || t.name} value={t.id || t.name}>{t.name} ({t.exercises?.length || 0} exercises)</option>
                      ))}
                    </select>
                  )}

                  {progVaultTab === 'programs' && (
                    <select
                      value={progSelectedSrcId}
                      onChange={(e) => {
                        setProgSelectedSrcId(e.target.value);
                        setProgSelectedSrcDayIdx(0);
                      }}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 text-white font-semibold transition-all"
                    >
                      <option value="">Choose Program Template...</option>
                      {allPrograms.map(p => (
                        <option key={p.id || p.name} value={p.id || p.name}>{p.name} ({p.weeks?.[0]?.days?.length || 0} days)</option>
                      ))}
                    </select>
                  )}
                </div>

                {/* Day Selector (If Program is chosen as Source) */}
                {progVaultTab === 'programs' && progSelectedSrcId && (() => {
                  const match = allPrograms.find(p => (p.id || p.name) === progSelectedSrcId);
                  if (!match) return null;
                  const days = match.weeks?.[0]?.days || [];
                  return (
                    <div className="space-y-2 bg-zinc-950 p-5 rounded-[24px] border border-zinc-850">
                      <label className="text-[10px] font-black text-orange-500 uppercase tracking-widest block mb-1">Select Day of Chosen Program:</label>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {days.map((day, idx) => (
                          <button
                            type="button"
                            key={idx}
                            onClick={() => setProgSelectedSrcDayIdx(idx)}
                            className={cn(
                              "px-3 py-2 text-[10px] font-black uppercase tracking-wider text-center transition-all truncate rounded-xl border",
                              progSelectedSrcDayIdx === idx 
                                ? "bg-orange-500/10 border-orange-500/45 text-orange-400 font-extrabold" 
                                : "bg-zinc-950 border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-900"
                            )}
                          >
                            {day.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Exercise List */}
                <div className="space-y-3">
                  <span className="text-[10px] font-black text-zinc-550 uppercase tracking-widest block ml-1">
                    Exercises available in selection:
                  </span>

                  {(() => {
                    let progSourceExercises: Exercise[] = [];
                    if (progVaultTab === 'custom') {
                      const match = templates.find(t => t.id === progSelectedSrcId);
                      if (match) progSourceExercises = match.exercises || [];
                    } else if (progVaultTab === 'curated') {
                      const match = WORKOUT_TEMPLATES.find(t => (t.id || t.name) === progSelectedSrcId);
                      if (match) progSourceExercises = match.exercises || [];
                    } else if (progVaultTab === 'programs') {
                      const match = allPrograms.find(p => (p.id || p.name) === progSelectedSrcId);
                      if (match) {
                        const matchDay = match.weeks?.[0]?.days?.[progSelectedSrcDayIdx];
                        progSourceExercises = matchDay?.exercises || [];
                      }
                    }

                    if (!progSelectedSrcId) {
                      return (
                        <div className="text-center py-12 border border-dashed border-zinc-800 rounded-3xl">
                          <Copy className="w-8 h-8 text-zinc-700 mx-auto mb-3" />
                          <p className="text-xs font-black text-zinc-500 uppercase tracking-wider">No Source Selected</p>
                          <p className="text-[10px] text-zinc-650 mt-1 max-w-sm mx-auto leading-relaxed">
                            Pick a workout or training split from the list above to view exercises and import them directly.
                          </p>
                        </div>
                      );
                    }

                    if (progSourceExercises.length === 0) {
                      return (
                        <div className="text-center py-10 border border-dashed border-zinc-800 rounded-3xl text-zinc-600 italic text-xs">
                          No exercises found or listed in this training schedule day.
                        </div>
                      );
                    }

                    return (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {progSourceExercises.map((ex, exIdx) => {
                          const hasVideo = !!ex.youtubeLink;
                          return (
                            <div 
                              key={exIdx}
                              className="p-5 bg-zinc-950 border border-zinc-850 hover:border-orange-500/20 rounded-2xl flex items-start justify-between gap-4 transition-all"
                            >
                              <div className="flex-1 min-w-0 space-y-2">
                                <div className="space-y-1">
                                  <h5 className="font-extrabold text-sm text-white uppercase italic tracking-tight line-clamp-1">{ex.name}</h5>
                                  {hasVideo && (
                                    <span className="inline-flex px-1.5 py-0.5 bg-red-500/10 text-red-500 border border-red-500/25 rounded text-[8px] font-black uppercase tracking-widest items-center gap-1">
                                      <Youtube className="w-2.5 h-2.5" />
                                      Video Attached
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-zinc-500">
                                  <span>Sets: <strong className="text-zinc-300">{ex.sets}</strong></span>
                                  <span>Reps: <strong className="text-zinc-300">{ex.reps}</strong></span>
                                  {ex.weight && <span>Wt: <strong className="text-zinc-300">{ex.weight}</strong></span>}
                                  {ex.rest && <span>Rest: <strong className="text-zinc-300">{ex.rest}</strong></span>}
                                </div>
                                {ex.coachNote && (
                                  <p className="text-[10px] text-zinc-550 italic line-clamp-1">"Note: {ex.coachNote}"</p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setProgramWorkoutsDraft(prev => {
                                    const draft = { ...prev };
                                    const currentExercises = draft[activeEditingDay] || [];
                                    draft[activeEditingDay] = [
                                      ...currentExercises,
                                      {
                                        name: ex.name,
                                        youtubeLink: ex.youtubeLink || '',
                                        sets: ex.sets || 3,
                                        reps: ex.reps || '12',
                                        weight: ex.weight || '',
                                        rest: ex.rest || '60s',
                                        coachNote: ex.coachNote || ''
                                      }
                                    ];
                                    return draft;
                                  });
                                  showToast(`Cloned "${ex.name}" into program day!`);
                                }}
                                className="px-3.5 py-2.5 bg-orange-500/10 hover:bg-orange-500 text-orange-500 hover:text-white rounded-xl transition-all border border-orange-500/10 text-[10px] font-black uppercase tracking-wider shrink-0 flex items-center gap-1.5"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                Clone
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>

              </div>

              {/* Footer */}
              <div className="p-6 border-t border-zinc-800 bg-zinc-950/40 text-center flex items-center justify-between px-8">
                <span className="text-[9px] text-zinc-650 font-mono uppercase tracking-[0.2em]">
                  Multi-protocol Target Duplication Engine
                </span>
                <button
                  type="button"
                  onClick={() => setShowProgramAddExerciseModal(false)}
                  className="px-5 py-2 bg-zinc-800 hover:bg-zinc-750 text-white rounded-xl text-[10px] font-bold uppercase tracking-widest"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {gDocPendingExport && (
          <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-[100] flex items-center justify-center p-6">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="bg-zinc-950 border border-zinc-800 rounded-[32px] p-8 max-w-md w-full relative overflow-hidden"
            >
              <div className="absolute top-0 right-0 p-6">
                <button
                  type="button"
                  onClick={() => setGDocPendingExport(null)}
                  className="p-2 bg-zinc-900 border border-zinc-800 rounded-full text-zinc-400 hover:text-white hover:border-zinc-700 transition-all"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-col items-center text-center space-y-6">
                <div className="inline-flex p-4 bg-orange-500/10 border border-orange-500/20 rounded-3xl text-orange-500">
                  <Shield className="w-8 h-8" />
                </div>

                <div className="space-y-2">
                  <h3 className="text-xl font-bold tracking-tight text-white">Google Integration Restricted</h3>
                  <p className="text-zinc-450 text-xs leading-relaxed">
                    The default server-side service account is restricted or not authorized in this workspace. 
                    Connect your personal Google account to export this protocol safely, or download it immediately as a formatted offline Word Document!
                  </p>
                </div>

                <div className="w-full space-y-3 pt-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const pending = gDocPendingExport;
                      setGDocPendingExport(null);
                      await handleExportToGoogleDoc(pending.item, pending.type, true);
                    }}
                    disabled={isAuthorizingGDoc}
                    className="w-full py-4 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-black text-xs uppercase tracking-widest rounded-2xl transition-all flex items-center justify-center gap-2 shadow-lg shadow-orange-500/20"
                  >
                    {isAuthorizingGDoc ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Authorizing...
                      </>
                    ) : (
                      <>
                        <ExternalLink className="w-4 h-4" />
                        Connect Account & Export
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const pending = gDocPendingExport;
                      setGDocPendingExport(null);
                      downloadAsWordDoc(pending.item, pending.type);
                    }}
                    className="w-full py-4 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-white font-black text-xs uppercase tracking-widest rounded-2xl transition-all flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4 text-orange-500" />
                    Download Word Doc (.doc)
                  </button>

                  <button
                    type="button"
                    onClick={() => setGDocPendingExport(null)}
                    className="w-full py-4 text-zinc-500 hover:text-zinc-450 font-black text-xs uppercase tracking-widest rounded-2xl transition-all"
                  >
                    Cancel Action
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {videoSearchConfig && videoSearchConfig.isOpen && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setVideoSearchConfig(null)}
              className="absolute inset-0 bg-black/95 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-3xl bg-zinc-900 border border-white/10 rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[85vh] z-[131]"
            >
              {/* Header */}
              <div className="p-6 md:p-8 border-b border-white/5 bg-zinc-950/40 flex items-center justify-between">
                <div>
                  <h3 className="font-black text-xl md:text-2xl uppercase italic tracking-tighter text-white flex items-center gap-2">
                    <Youtube className="w-6 h-6 text-red-500 shrink-0" />
                    DEMO VIDEO SEARCH <span className="text-zinc-500">ENGINE</span>
                  </h3>
                  <p className="text-orange-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">
                    Powered by Gemini Search Grounding
                  </p>
                </div>
                <button 
                  onClick={() => setVideoSearchConfig(null)} 
                  className="p-2.5 bg-zinc-950 rounded-2xl text-zinc-500 hover:text-white border border-white/5 transition-all"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 md:p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1">
                {/* Search query input */}
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                    Search Phrase
                  </label>
                  <div className="flex gap-3">
                    <input
                      type="text"
                      value={modalSearchQuery}
                      onChange={(e) => setModalSearchQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleModalSearch(modalSearchQuery)}
                      placeholder="e.g. Barbell Squat Form"
                      className="flex-1 bg-zinc-950 border border-white/10 rounded-2xl px-5 py-4 text-sm text-white font-bold outline-none focus:border-orange-500/40 transition-all placeholder:text-zinc-700"
                    />
                    <button
                      onClick={() => handleModalSearch(modalSearchQuery)}
                      disabled={isModalSearching}
                      className="px-6 py-4 bg-orange-500 hover:bg-orange-600 text-white font-black uppercase text-xs tracking-widest rounded-2xl transition-all shadow-lg shadow-orange-500/10 flex items-center justify-center gap-2 disabled:opacity-40"
                    >
                      {isModalSearching ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Search className="w-4 h-4" />
                      )}
                      <span>Search</span>
                    </button>
                  </div>
                </div>

                {/* Search Results list */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                      Suggested Video Results
                    </h4>
                    {modalSearchResults.length > 0 && (
                      <span className="text-[9px] text-zinc-500 bg-zinc-950 px-2.5 py-1 rounded-full border border-white/5 font-mono">
                        {modalSearchResults.length} Options Found
                      </span>
                    )}
                  </div>

                  {isModalSearching ? (
                    <div className="py-12 flex flex-col items-center justify-center space-y-4 border border-white/5 border-dashed rounded-3xl bg-zinc-950/30">
                      <div className="w-10 h-10 border-4 border-orange-500/20 border-t-orange-500 rounded-full animate-spin" />
                      <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 animate-pulse">
                        Scanning Web Index for High Quality Form Guides...
                      </p>
                    </div>
                  ) : modalSearchResults.length > 0 ? (
                    <div className="space-y-3.5 max-h-[350px] overflow-y-auto pr-1">
                      {modalSearchResults.map((video, vIdx) => {
                        const videoId = getYouTubeId(video.url);
                        const isShorts = video.url.includes('/shorts/');
                        const isCurrentlyPreviewing = previewingId === videoId;
                        
                        return (
                          <div 
                            key={vIdx}
                            className="bg-zinc-950/80 border border-white/5 rounded-3xl p-4 flex flex-col md:flex-row gap-4 hover:border-orange-500/20 transition-all items-center"
                          >
                            {/* Left: Thumbnail / Embed */}
                            {videoId ? (
                              <div className="relative w-full md:w-44 aspect-video rounded-2xl overflow-hidden bg-zinc-900 border border-white/5 shrink-0">
                                {isCurrentlyPreviewing ? (
                                  <iframe
                                    src={`https://www.youtube.com/embed/${videoId}?autoplay=1&mute=1&rel=0`}
                                    className="w-full h-full"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                  />
                                ) : (
                                  <div className="relative w-full h-full group/preview cursor-pointer" onClick={() => setPreviewingId(videoId)}>
                                    <img 
                                      src={`https://img.youtube.com/vi/${videoId}/mqdefault.jpg`} 
                                      alt="Thumbnail" 
                                      className="w-full h-full object-cover opacity-60 group-hover/preview:opacity-85 transition-opacity"
                                      referrerPolicy="no-referrer"
                                    />
                                    <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                                      <div className="p-2.5 bg-black/60 backdrop-blur-md rounded-full border border-white/10 group-hover/preview:scale-110 transition-transform">
                                        <Play className="w-4 h-4 text-orange-500 fill-current" />
                                      </div>
                                    </div>
                                    {isShorts && (
                                      <div className="absolute bottom-2 right-2 bg-red-600 text-[8px] font-black uppercase px-1.5 py-0.5 rounded text-white tracking-widest">
                                        Shorts
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="w-full md:w-44 aspect-video rounded-2xl bg-zinc-900 border border-white/5 flex items-center justify-center text-zinc-700 font-mono text-[9px] uppercase shrink-0">
                                Link Preview N/A
                              </div>
                            )}

                            {/* Middle: Details */}
                            <div className="flex-1 min-w-0 text-center md:text-left space-y-1">
                              <span className="text-[9px] font-black uppercase px-2 py-0.5 bg-white/5 rounded border border-white/5 text-zinc-400">
                                {video.channel || 'Verified Source'}
                              </span>
                              <h5 className="font-bold text-white text-sm tracking-tight leading-tight line-clamp-2 uppercase mt-1">
                                {video.title}
                              </h5>
                              <p className="text-[10px] text-zinc-500 font-mono truncate">
                                {video.url}
                              </p>
                            </div>

                            {/* Right: Select Action */}
                            <div className="shrink-0 flex flex-row md:flex-col gap-2">
                              <button
                                onClick={() => {
                                  videoSearchConfig.onSelect(video.url);
                                  setVideoSearchConfig(null);
                                  showToast('Exercise Video Configured!');
                                }}
                                className="px-4 py-2.5 bg-orange-500/10 hover:bg-orange-500 border border-orange-500/20 text-orange-500 hover:text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all"
                              >
                                Select Video
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-12 border border-dashed border-white/5 rounded-3xl text-center space-y-2 bg-zinc-950/10">
                      <p className="text-xs font-black uppercase tracking-tight text-zinc-500">
                        No active results loaded
                      </p>
                      <p className="text-[10px] text-zinc-600 font-medium max-w-sm mx-auto">
                        Type the exercise above and hit search to query high quality form guides from fitness authorities.
                      </p>
                    </div>
                  )}
                </div>

                {/* Manual paste field option as requested */}
                <div className="pt-4 border-t border-white/5 space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                    Or Manually Paste a Link
                  </label>
                  <div className="flex gap-3">
                    <input
                      type="text"
                      defaultValue={videoSearchConfig.currentUrl}
                      id="manualVideoUrlInputTemplates"
                      placeholder="Paste YouTube, YouTube Shorts, or Vimeo URL..."
                      className="flex-1 bg-zinc-950 border border-white/10 rounded-2xl px-5 py-4 text-xs text-white font-mono outline-none focus:border-orange-500/40 transition-all placeholder:text-zinc-700"
                    />
                    <button
                      onClick={() => {
                        const inputEl = document.getElementById('manualVideoUrlInputTemplates') as HTMLInputElement;
                        if (inputEl) {
                          videoSearchConfig.onSelect(inputEl.value.trim());
                          setVideoSearchConfig(null);
                          showToast('Custom Link Applied!');
                        }
                      }}
                      className="px-6 py-4 bg-zinc-950 hover:bg-white hover:text-zinc-950 text-white font-black uppercase text-xs tracking-widest rounded-2xl border border-white/5 transition-all flex items-center justify-center"
                    >
                      Apply Link
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

function RemindersView({ clients, showToast, currentUser }: { clients: UserProfile[], showToast: (m: string) => void, currentUser: User }) {
  const [selectedClients, setSelectedClients] = useState<string[]>([]);
  const [messageType, setMessageType] = useState<'motivation' | 'reminder'>('motivation');
  const [messageText, setMessageText] = useState('');
  const [sending, setSending] = useState(false);
  const [dbTemplates, setDbTemplates] = useState<MessageTemplate[]>([]);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [scanningAdherence, setScanningAdherence] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchMessageTemplates()
      .then((data) => {
        if (!cancelled) setDbTemplates(data);
      })
      .catch((error) => {
        console.warn('Failed to fetch message templates in RemindersView:', error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleClient = (uid: string) => {
    setSelectedClients(prev => 
      prev.includes(uid) ? prev.filter(id => id !== uid) : [...prev, uid]
    );
  };

  const generateWithAi = async () => {
    setGeneratingAi(true);
    try {
      let clientName = 'Champ';
      if (selectedClients.length > 0) {
        const firstClient = clients.find(c => c.uid === selectedClients[0]);
        if (firstClient?.displayName) {
          clientName = firstClient.displayName.split(' ')[0];
        }
      }

      const res = await fetch('/api/notifications/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: messageType,
          clientName,
          context: 'Encourage maximum training discipline and physical momentum'
        })
      });

      if (!res.ok) throw new Error('Failed to generate template copy');
      const data = await res.json();
      if (data.text) {
        setMessageText(data.text);
        showToast('AI copy written successfully!');
      }
    } catch (err: any) {
      console.error(err);
      showToast('AI copywriting error: ' + err.message);
    } finally {
      setGeneratingAi(false);
    }
  };

  const triggerAdherenceScan = async () => {
    setScanningAdherence(true);
    try {
      const res = await fetch('/api/notifications/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'adherence_check' })
      });
      if (!res.ok) throw new Error('Adherence scanning failed');
      const data = await res.json();
      showToast(data.message || 'Adherence check successfully executed.');
    } catch (err: any) {
      console.error(err);
      showToast('Scan failed: ' + err.message);
    } finally {
      setScanningAdherence(false);
    }
  };

  const sendBroadcast = async () => {
    if (selectedClients.length === 0 || !messageText.trim()) return;
    setSending(true);
    try {
      const promises = selectedClients.map(async (clientId) => {
        // 1. Write in-app notification message
        await addDoc(collection(db, 'messages'), {
          senderId: currentUser.uid,
          receiverId: clientId,
          participants: [currentUser.uid, clientId],
          text: messageText,
          type: messageType,
          isRead: false,
          createdAt: serverTimestamp()
        });

        // 2. Trigger Real-Time FCM Push Notification
        await triggerPushNotification(
          clientId,
          messageType === 'motivation' ? 'Coach Nik Motivation ⚡️' : 'Coach Nik Reminder 📋',
          messageText,
          { type: messageType }
        ).catch(err => console.error(`FCM Broadcast failed for client ${clientId}:`, err));
      });

      await Promise.all(promises);
      showToast(`Delivered Real-Time FCM Broadcast to ${selectedClients.length} clients!`);
      setMessageText('');
      setSelectedClients([]);
    } catch (error) {
      console.error('Error sending reminders:', error);
      showToast('Failed to send messages.');
    } finally {
      setSending(false);
    }
  };

  const motivationTemplates = [
    "The pain you feel today will be the strength you feel tomorrow. Keep pushing! ⚡️",
    "Discipline over motivation. Finish the week strong! 🦾",
    "Don't stop when you're tired, stop when you're done. Let's get it! 🔥",
    "Your future self is thanking you for this workout. Stay focused! 🎯",
    "Elite performance requires elite consistency. Log that session! 💎",
    "Success isn't owned, it's leased. And rent is due every day. Go get it! 🦁",
    "Small daily improvements are the key to staggering long-term results. 📈",
    "The only bad workout is the one that didn't happen. No excuses today! ⚔️",
    "You are stronger than your strongest excuse. Show me what you've got! 🌪",
    "Champion mindset: Find a way, not an excuse. Locked in! 🏆",
    ...dbTemplates.filter(t => t.category === 'motivation').map(t => t.content)
  ];

  const reminderTemplates = [
    "Movement is medicine. Make sure you get your steps in today! 👣",
    "Hydration check! 💧 Have you hit your water goals for the day?",
    "Recovery is just as important as the work. Prioritize your sleep tonight! 🌙",
    "Nutrition check: Are you hitting your protein targets today? 🥩",
    "Log your weights! Data allows us to track your progress effectively. 📉",
    "Check your form on those heavy sets. Quality over quantity! 👁",
    "Weekly check-in reminder: Don't forget to update your metrics! 📋",
    "Sunday Reset: Prep your meals and plan your training for the week ahead! 🥗",
    "Did you stretch today? Mobility keeps you in the game. 🧘‍♂️",
    "Reminder to log your supplements. Consistency is king! 💊",
    ...dbTemplates.filter(t => t.category === 'reminder').map(t => t.content)
  ];

  return (
    <div className="space-y-8">
      <div className="bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 space-y-8">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-zinc-800 pb-6">
          <div className="flex items-center gap-4">
            <div className={cn(
              "p-4 rounded-2xl text-white shadow-lg",
              messageType === 'motivation' ? "bg-purple-500 shadow-purple-500/20" : "bg-blue-500 shadow-blue-500/20"
            )}>
              {messageType === 'motivation' ? <Sparkles className="w-6 h-6" /> : <Bell className="w-6 h-6" />}
            </div>
            <div>
              <h3 className="text-2xl font-black uppercase tracking-tighter italic text-white">Coach <span className="text-orange-500">Broadcast</span> Console</h3>
              <p className="text-zinc-500 text-sm font-medium">Deploy motivational tactical alerts or discipline reminders to multiple athletes.</p>
            </div>
          </div>
          <button
            onClick={triggerAdherenceScan}
            disabled={scanningAdherence}
            className="px-4 py-2.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-450 border border-rose-500/20 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 self-start sm:self-auto"
            title="Scan all athletes for declining consistency (<50% adherence) and alert both coach and athletes."
          >
            {scanningAdherence ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4 text-rose-450 animate-pulse" />}
            Scan Compliance Risks
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          <div className="space-y-6">
            <div className="space-y-3">
              <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">1. Select Message Type</label>
              <div className="flex gap-2">
                <button
                  onClick={() => setMessageType('motivation')}
                  className={cn(
                    "flex-1 py-3 rounded-xl font-bold text-sm transition-all border",
                    messageType === 'motivation' 
                      ? "bg-purple-500/10 border-purple-500/50 text-purple-400" 
                      : "bg-zinc-950 border-zinc-800 text-zinc-500 hover:border-zinc-700"
                  )}
                >
                  Motivation
                </button>
                <button
                  onClick={() => setMessageType('reminder')}
                  className={cn(
                    "flex-1 py-3 rounded-xl font-bold text-sm transition-all border",
                    messageType === 'reminder' 
                      ? "bg-blue-500/10 border-blue-500/50 text-blue-400" 
                      : "bg-zinc-950 border-zinc-800 text-zinc-500 hover:border-zinc-700"
                  )}
                >
                  Reminder
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">2. Choose Template or Write</label>
                <button
                  type="button"
                  onClick={generateWithAi}
                  disabled={generatingAi}
                  className="text-[10px] bg-orange-500/10 hover:bg-orange-500/20 text-orange-450 font-bold px-3 py-1.5 rounded-xl border border-orange-500/20 transition-all flex items-center gap-1.5 shadow-sm"
                >
                  {generatingAi ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-orange-400" />}
                  Generate with AI
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {(messageType === 'motivation' ? motivationTemplates : reminderTemplates).map((t, i) => (
                  <button
                    key={i}
                    onClick={() => setMessageText(t)}
                    className="text-[10px] bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-zinc-400 hover:border-zinc-600 transition-all text-left max-w-xs"
                  >
                    {t}
                  </button>
                ))}
              </div>
              <div className="relative">
                <textarea
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder="Type your message here..."
                  maxLength={160}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-sm text-white focus:ring-1 focus:ring-orange-500 outline-none min-h-[120px] pr-4"
                />
                <div className="absolute bottom-3 right-4 text-[10px] font-bold text-zinc-550">
                  {messageText.length} / 160 characters
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">3. Select Clients ({selectedClients.length})</label>
              <button 
                onClick={() => setSelectedClients(selectedClients.length === clients.length ? [] : clients.map(c => c.uid))}
                className="text-[10px] font-bold text-orange-500 uppercase hover:underline"
              >
                {selectedClients.length === clients.length ? 'Deselect All' : 'Select All'}
              </button>
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 max-h-[300px] overflow-y-auto custom-scrollbar space-y-2">
              {clients.map(client => (
                <button
                  key={client.uid}
                  onClick={() => toggleClient(client.uid)}
                  className={cn(
                    "w-full flex items-center justify-between p-3 rounded-xl border transition-all",
                    selectedClients.includes(client.uid)
                      ? "bg-orange-500/10 border-orange-500/50 text-white"
                      : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700"
                  )}
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full overflow-hidden border border-zinc-800">
                      <img 
                        src={getAvatarUrl(client.email || undefined, client.gender, client.photoURL)} 
                        alt={client.displayName} 
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <span className="text-sm font-medium">{client.displayName}</span>
                  </div>
                  {selectedClients.includes(client.uid) && <CheckCircle className="w-4 h-4 text-orange-500" />}
                </button>
              ))}
            </div>

            <button
              onClick={sendBroadcast}
              disabled={sending || selectedClients.length === 0 || !messageText.trim()}
              className="w-full py-4 bg-orange-500 text-white font-bold rounded-2xl hover:bg-orange-600 disabled:opacity-50 transition-all shadow-xl shadow-orange-500/20 flex items-center justify-center gap-2"
            >
              {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
              {sending ? 'Sending...' : `Send to ${selectedClients.length} Clients`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DuplicateWorkoutModal({ workout, clients, onClose, onDuplicate, showToast }: { 
  workout: Workout, 
  clients: UserProfile[], 
  onClose: () => void, 
  onDuplicate: (workout: Workout) => void,
  showToast: (m: string, t?: 'success' | 'error') => void
}) {
  const [selectedClient, setSelectedClient] = useState<UserProfile | null>(null);
  const [targetDate, setTargetDate] = useState<string>(workout.scheduledDate || '');
  const [duplicating, setDuplicating] = useState(false);
  const [search, setSearch] = useState('');

  const filteredClients = clients.filter(c => 
    c.displayName?.toLowerCase().includes(search.toLowerCase()) || 
    c.email.toLowerCase().includes(search.toLowerCase())
  );

  const handleDuplicate = async () => {
    if (!selectedClient) return;
    setDuplicating(true);
    try {
      const newWorkout = {
        ...workout,
        clientId: selectedClient.uid,
        scheduledDate: targetDate,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        // Reset completion status for duplication
        isCompleted: false,
        completionStatus: false,
      };
      delete (newWorkout as any).id; // Ensure we don't copy the ID
      
      // Also reset completion for nested exercises if they exist
      if (newWorkout.exercises) {
        newWorkout.exercises = newWorkout.exercises.map(ex => ({
          ...ex,
          isCompleted: false,
          completedSets: 0,
          completedReps: '',
          completedWeight: '',
          clientNote: ''
        }));
      }

      const docRef = await addDoc(collection(db, 'workouts'), sanitizeFirestorePayload(newWorkout));
      invalidateClientCaches(selectedClient.uid);
      
      // Notify the client using cached admin profile
      const adminProfile = await fetchAdminProfile();
      const adminUid = adminProfile?.uid || auth.currentUser?.uid || 'admin';

      await addDoc(collection(db, 'messages'), {
        senderId: adminUid,
        receiverId: selectedClient.uid,
        participants: [adminUid, selectedClient.uid],
        text: `Hey! I've assigned a new activity for you: Week ${workout.weekNumber}, Day ${workout.dayNumber} on ${targetDate}. Let's crush it! 🚀`,
        isRead: false,
        type: 'motivation',
        createdAt: serverTimestamp()
      });

      triggerPushNotification(
        selectedClient.uid, 
        'New Workout Assigned!', 
        `Coach Nik assigned a new workout for you on ${targetDate}.`,
        { type: 'workout', week: workout.weekNumber, day: workout.dayNumber }
      );

      onDuplicate({ id: docRef.id, ...newWorkout } as Workout);
    } catch (error) {
      console.error('Error duplicating workout:', error);
      showToast('Failed to duplicate workout', 'error');
    } finally {
      setDuplicating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="relative w-full max-w-lg bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="p-6 border-b border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-xl uppercase italic tracking-tight flex items-center gap-2">
              <Copy className="w-5 h-5 text-orange-500" />
              Duplicate Workout
            </h3>
            <p className="text-xs text-zinc-500 font-medium">Replicating Cycle Week {workout.weekNumber} Day {workout.dayNumber}</p>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-white">
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto custom-scrollbar space-y-6">
          <div className="space-y-4">
            <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Target Date</label>
            <input 
              type="date" 
              value={targetDate} 
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-white focus:border-orange-500 outline-none transition-all"
            />
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Select Athlete</label>
              {selectedClient && (
                <button 
                  onClick={() => setSelectedClient(null)}
                  className="text-[10px] font-black uppercase text-orange-500 hover:underline"
                >
                  Clear Selection
                </button>
              )}
            </div>
            
            {!selectedClient ? (
              <div className="space-y-4">
                <div className="relative">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-600" />
                  <input 
                    type="text" 
                    placeholder="Search athletes..." 
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl pl-12 pr-4 py-3 text-sm outline-none focus:border-orange-500/50"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 max-h-[300px] overflow-y-auto custom-scrollbar">
                  {filteredClients.map(client => (
                    <button
                      key={client.uid}
                      onClick={() => setSelectedClient(client)}
                      className="flex items-center gap-3 p-3 bg-zinc-950 border border-zinc-800 rounded-xl hover:border-orange-500/30 transition-all group"
                    >
                      <div className="w-8 h-8 rounded-full overflow-hidden border border-white/5">
                        <img src={getAvatarUrl(client.email, client.gender, client.photoURL)} className="w-full h-full object-cover" />
                      </div>
                      <span className="font-bold text-sm text-zinc-300 group-hover:text-white transition-colors">{client.displayName}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-4 p-4 bg-orange-500/5 border border-orange-500/20 rounded-2xl">
                <div className="w-12 h-12 rounded-2xl overflow-hidden border border-orange-500/50">
                  <img src={getAvatarUrl(selectedClient.email, selectedClient.gender, selectedClient.photoURL)} className="w-full h-full object-cover" />
                </div>
                <div>
                  <p className="font-black text-white uppercase">{selectedClient.displayName}</p>
                  <p className="text-[10px] text-zinc-500 uppercase font-bold">{selectedClient.email}</p>
                </div>
                <div className="ml-auto p-2 bg-orange-500 text-white rounded-xl">
                  <Check className="w-4 h-4" />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="p-6 border-t border-zinc-800">
          <button
            onClick={handleDuplicate}
            disabled={!selectedClient || !targetDate || duplicating}
            className="w-full bg-orange-500 text-white font-black py-4 rounded-2xl hover:bg-orange-600 disabled:opacity-50 transition-all shadow-xl shadow-orange-500/20 flex items-center justify-center gap-3"
          >
            {duplicating ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Copy className="w-5 h-5" />
            )}
            <span>{duplicating ? 'Replicating...' : 'Duplicate Workout'}</span>
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function CalendarView({ clients, showToast, confirmAction }: { clients: UserProfile[], showToast: (m: string, t?: 'success' | 'error') => void, confirmAction: (t: string, m: string, c: () => void) => void }) {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [loadingCalendar, setLoadingCalendar] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [selectedClientForSchedule, setSelectedClientForSchedule] = useState<UserProfile | null>(null);
  const [editingWorkout, setEditingWorkout] = useState<Workout | null>(null);
  const [duplicatingWorkout, setDuplicatingWorkout] = useState<Workout | null>(null);

  const fetchMonthWorkouts = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingCalendar(true);
    setCalendarError(null);
    try {
      const monthStartStr = format(startOfWeek(startOfMonth(currentMonth)), 'yyyy-MM-dd');
      const monthEndStr = format(endOfWeek(endOfMonth(currentMonth)), 'yyyy-MM-dd');
      const q = query(
        collection(db, 'workouts'),
        where('scheduledDate', '>=', monthStartStr),
        where('scheduledDate', '<=', monthEndStr),
        limit(150)
      );
      const snapshot = await getDocs(q);
      setWorkouts(snapshot.docs.map(d => ({ id: d.id, ...d.data() }) as Workout));
    } catch (error) {
      console.error('Error loading calendar workouts:', error);
      setCalendarError(getReadableFirestoreError(error));
    } finally {
      setLoadingCalendar(false);
    }
  }, [currentMonth]);

  useEffect(() => {
    fetchMonthWorkouts();
  }, [fetchMonthWorkouts]);

  const days = useMemo(() => {
    const start = startOfWeek(startOfMonth(currentMonth));
    const end = endOfWeek(endOfMonth(currentMonth));
    return eachDayOfInterval({ start, end });
  }, [currentMonth]);

  const getWorkoutsForDay = (day: Date) => {
    const dateStr = format(day, 'yyyy-MM-dd');
    return workouts.filter(w => w.scheduledDate === dateStr);
  };

  const handleEditWorkout = (workout: Workout) => {
    const client = clients.find(c => c.uid === workout.clientId);
    setEditingWorkout(workout);
    setSelectedClientForSchedule(client || null);
    setSelectedDate(parseISO(workout.scheduledDate!));
    setShowScheduleModal(true);
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-3xl overflow-hidden shadow-2xl">
      <div className="p-6 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/50">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-orange-500 rounded-2xl text-white shadow-lg shadow-orange-500/20">
            <Calendar className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-xl font-bold">{format(currentMonth, 'MMMM yyyy')}</h3>
            <p className="text-xs text-zinc-500 font-medium uppercase tracking-wider">Workout Schedule</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchMonthWorkouts}
            disabled={loadingCalendar}
            className="p-2 hover:bg-zinc-800 rounded-xl transition-colors text-zinc-400 disabled:opacity-50"
            title="Refresh month schedule"
          >
            <RefreshCcw className={cn("w-4 h-4", loadingCalendar && "animate-spin")} />
          </button>
          <button 
            onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
            className="p-2 hover:bg-zinc-800 rounded-xl transition-colors text-zinc-400"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button 
            onClick={() => setCurrentMonth(new Date())}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 rounded-xl text-xs font-bold transition-colors"
          >
            Today
          </button>
          <button 
            onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
            className="p-2 hover:bg-zinc-800 rounded-xl transition-colors text-zinc-400"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {calendarError && (
        <div className="m-4 bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
          {calendarError}
        </div>
      )}

      <div className="grid grid-cols-7 border-b border-zinc-800">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
          <div key={day} className="py-3 text-center text-[10px] font-bold text-zinc-500 uppercase tracking-widest border-r border-zinc-800 last:border-0">
            {day}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7">
        {days.map((day, idx) => {
          const dayWorkouts = getWorkoutsForDay(day);
          const isCurrentMonth = isSameMonth(day, currentMonth);
          
          return (
            <div 
              key={idx} 
              className={cn(
                "min-h-[120px] p-2 border-r border-b border-zinc-800 last:border-r-0 relative group transition-colors",
                !isCurrentMonth ? "bg-zinc-950/30" : "bg-zinc-900/20",
                isToday(day) && "bg-orange-500/5"
              )}
            >
              <div className="flex items-center justify-between mb-2">
                <span className={cn(
                  "text-xs font-bold w-6 h-6 flex items-center justify-center rounded-full transition-colors",
                  isToday(day) ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : 
                  isCurrentMonth ? "text-zinc-400" : "text-zinc-700"
                )}>
                  {format(day, 'd')}
                </span>
                <button
                  onClick={() => {
                    setSelectedDate(day);
                    setShowScheduleModal(true);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 hover:bg-orange-500 hover:text-white rounded-md transition-all text-zinc-600"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <div className="space-y-1 overflow-y-auto max-h-[80px] custom-scrollbar">
                {dayWorkouts.map(w => {
                  const client = clients.find(c => c.uid === w.clientId);
                  return (
                    <div 
                      key={w.id} 
                      onClick={(e) => {
                        e.stopPropagation();
                        handleEditWorkout(w);
                      }}
                      className="group/item relative px-2 py-1 bg-zinc-800 border border-zinc-700 rounded-md text-[9px] font-bold text-zinc-300 truncate hover:border-orange-500/50 transition-colors cursor-pointer"
                      title={`${client?.displayName || 'Client'}: Week ${w.weekNumber} Day ${w.dayNumber}`}
                    >
                      <span className="text-orange-500 mr-1">{client?.displayName?.split(' ')[0] || 'Client'}</span>
                      W{w.weekNumber}D{w.dayNumber}
                      
                      <div className="flex gap-1 absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/item:opacity-100 bg-zinc-900 rounded p-0.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setDuplicatingWorkout(w);
                          }}
                          className="p-0.5 hover:text-orange-500 transition-all"
                          title="Duplicate"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmAction(
                              'Delete Workout',
                              `Are you sure you want to delete the workout for ${client?.displayName}?`,
                              async () => {
                                try {
                                  await deleteDoc(doc(db, 'workouts', w.id!));
                                  setWorkouts(prev => prev.filter(item => item.id !== w.id));
                                  invalidateClientCaches(w.clientId);
                                  showToast('Workout deleted successfully');
                                } catch (err) {
                                  handleFirestoreError(err, OperationType.DELETE, `workouts/${w.id}`);
                                  showToast('Failed to delete workout', 'error');
                                }
                              }
                            );
                          }}
                          className="p-0.5 hover:text-red-500 transition-all"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <AnimatePresence>
        {duplicatingWorkout && (
          <DuplicateWorkoutModal
            workout={duplicatingWorkout}
            clients={clients}
            onClose={() => setDuplicatingWorkout(null)}
            onDuplicate={(newWorkout) => {
              setDuplicatingWorkout(null);
              setWorkouts(prev => [newWorkout, ...prev]);
              showToast('Workout replicated successfully');
            }}
            showToast={showToast}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showScheduleModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowScheduleModal(false)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-4xl bg-zinc-900 border border-zinc-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            >
              <div className="p-6 border-b border-zinc-800 flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-xl">{editingWorkout ? 'Edit Workout' : 'Schedule Workout'}</h3>
                  <p className="text-xs text-zinc-500 font-medium">{selectedDate && format(selectedDate, 'EEEE, MMMM do')}</p>
                </div>
                <button 
                  onClick={() => {
                    setShowScheduleModal(false);
                    setEditingWorkout(null);
                    setSelectedClientForSchedule(null);
                  }} 
                  className="text-zinc-500 hover:text-white"
                >
                  <Plus className="w-6 h-6 rotate-45" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto custom-scrollbar space-y-6">
                {!selectedClientForSchedule ? (
                  <div className="space-y-4">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest">Select Client</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {clients.map(client => (
                        <button
                          key={client.uid}
                          onClick={() => setSelectedClientForSchedule(client)}
                          className="flex items-center gap-3 p-4 bg-zinc-950 border border-zinc-800 rounded-2xl hover:border-orange-500/50 transition-all group"
                        >
                          <div className="w-10 h-10 rounded-full bg-zinc-900 flex items-center justify-center font-bold text-zinc-500 group-hover:bg-orange-500 group-hover:text-white transition-colors">
                            {client.displayName?.charAt(0) || client.email.charAt(0)}
                          </div>
                          <div className="text-left">
                            <div className="font-bold text-sm">{client.displayName || 'Unnamed Client'}</div>
                            <div className="text-[10px] text-zinc-500 uppercase font-bold">{client.email}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-6">
                    <div className="flex items-center justify-between bg-zinc-950 p-4 rounded-2xl border border-zinc-800">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-orange-500 flex items-center justify-center font-bold text-white">
                          {selectedClientForSchedule.displayName?.charAt(0) || selectedClientForSchedule.email.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-sm">{selectedClientForSchedule.displayName}</div>
                          <div className="text-[10px] text-zinc-500 font-bold uppercase">Scheduling for {selectedDate && format(selectedDate, 'MMM do')}</div>
                        </div>
                      </div>
                      <button 
                        onClick={() => setSelectedClientForSchedule(null)}
                        className="text-xs font-bold text-orange-500 hover:underline"
                      >
                        Change Client
                      </button>
                    </div>
                    
                    <WorkoutManager 
                      client={selectedClientForSchedule} 
                      clients={clients}
                      initialDate={selectedDate || undefined} 
                      initialWorkout={editingWorkout || undefined}
                      onSave={() => {
                        setShowScheduleModal(false);
                        setSelectedClientForSchedule(null);
                        setEditingWorkout(null);
                        fetchMonthWorkouts();
                        showToast(editingWorkout ? 'Workout updated' : 'Workout assigned');
                      }}
                      showToast={showToast}
                      confirmAction={confirmAction}
                    />
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AdminProfileSection({ user, profile, showToast }: { user: User, profile: UserProfile, showToast: (m: string, t?: 'success' | 'error') => void }) {
  const [formData, setFormData] = useState({
    displayName: profile.displayName || '',
    photoURL: profile.photoURL || '',
    gender: profile.gender || '',
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      showToast('Image too large (max 2MB)', 'error');
      return;
    }

    setIsUploading(true);
    try {
      const storageRef = ref(storage, `profiles/${user.uid}/${file.name}_${Date.now()}`);
      await uploadBytes(storageRef, file);
      const downloadURL = await getDownloadURL(storageRef);
      setFormData(prev => ({ ...prev, photoURL: downloadURL }));
      showToast('Image uploaded! Save profile to apply.', 'success');
    } catch (error) {
      console.error('Error uploading image:', error);
      showToast('Failed to upload image. Please ensure check storage settings.', 'error');
    } finally {
      setIsUploading(false);
    }
  };

  const handleSave = async () => {
    const initial = {
      displayName: profile.displayName || '',
      photoURL: profile.photoURL || '',
      gender: profile.gender || '',
    };
    if (isDeepEqual(formData, initial)) {
      showToast('No changes to save.');
      return;
    }
    setIsSaving(true);
    try {
      await updateDoc(doc(db, 'users', user.uid), sanitizeFirestorePayload(formData))
        .catch(err => handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`));
      invalidateCache(CACHE_KEYS.ADMIN_PROFILE);
      showToast('Profile updated!');
    } catch (error) {
      console.error('Error updating profile:', error);
      showToast('Failed to update profile', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-12">
      <div className="flex items-center justify-between">
        <h3 className="text-3xl font-black uppercase italic tracking-tighter">Coach <span className="text-orange-500">Settings</span></h3>
        <button 
          onClick={handleSave} 
          disabled={isSaving}
          className="px-8 py-3 bg-orange-500 text-white font-black text-xs uppercase tracking-widest rounded-2xl hover:shadow-[0_0_20px_rgba(249,115,22,0.4)] transition-all disabled:opacity-50"
        >
          {isSaving ? 'Synchronizing...' : 'Save Configuration'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="bg-zinc-900 border border-white/5 p-10 rounded-[48px] flex flex-col items-center text-center space-y-6">
          <div className="relative group">
            <div className="w-40 h-40 rounded-[48px] overflow-hidden border-4 border-orange-500 shadow-2xl relative">
              {isUploading && (
                <div className="absolute inset-0 bg-black/80 flex items-center justify-center z-10 rounded-[48px]">
                  <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                </div>
              )}
              <img 
                src={getAvatarUrl(user.email || undefined, formData.gender, formData.photoURL)} 
                alt="Profile" 
                className="w-full h-full object-cover"
              />
            </div>
            <label className="absolute -bottom-4 -right-4 p-5 bg-orange-500 text-white rounded-[24px] shadow-2xl cursor-pointer hover:scale-110 active:scale-95 transition-all">
              <Camera className="w-6 h-6" />
              <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
            </label>
          </div>
          <div>
            <h4 className="text-2xl font-black uppercase tracking-tighter">{formData.displayName || 'Profile Name'}</h4>
            <p className="text-zinc-500 text-sm font-bold uppercase tracking-widest">{profile.role}</p>
          </div>
          <div className="pt-6 border-t border-white/5 w-full">
            <p className="text-[10px] text-zinc-600 font-bold uppercase tracking-[0.2em]">Profile Authorization</p>
            <p className="text-zinc-400 text-xs font-mono mt-2 truncate w-full">{user.uid}</p>
          </div>
        </div>

        <div className="lg:col-span-2 space-y-6">
          <div className="bg-zinc-900 border border-white/5 p-10 rounded-[48px] space-y-8">
            <div className="space-y-4">
              <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Public Display Name</label>
              <input 
                type="text" 
                value={formData.displayName}
                onChange={(e) => setFormData({ ...formData, displayName: e.target.value })}
                className="w-full bg-zinc-950 border border-white/10 rounded-2xl p-4 text-white focus:border-orange-500 outline-none transition-all"
                placeholder="Coach Name"
              />
            </div>
            <div className="space-y-4">
              <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Avatar Resource URL</label>
              <input 
                type="text" 
                value={formData.photoURL}
                onChange={(e) => setFormData({ ...formData, photoURL: e.target.value })}
                className="w-full bg-zinc-950 border border-white/10 rounded-2xl p-4 text-white focus:border-orange-500 outline-none transition-all"
                placeholder="https://..."
              />
            </div>
            <div className="space-y-4">
              <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Identity Representation</label>
              <select 
                value={formData.gender}
                onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                className="w-full bg-zinc-950 border border-white/10 rounded-2xl p-4 text-white focus:border-orange-500 outline-none transition-all"
              >
                <option value="">Select Identity</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
              </select>
            </div>
          </div>

          <div className="bg-zinc-900 border border-white/5 p-10 rounded-[48px] space-y-6 opacity-50">
             <div className="flex items-center gap-4 text-zinc-500">
               <Shield className="w-5 h-5" />
               <h4 className="text-xs font-black uppercase tracking-widest">Advanced Permissions</h4>
             </div>
             <p className="text-sm text-zinc-600 italic">Advanced administrative controls are locked to preserve system integrity.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function ClientDetailsEditor({ client, showToast, onClientUpdated }: { client: UserProfile, showToast: (m: string, t?: 'success' | 'error') => void, onClientUpdated?: (updated: UserProfile) => void }) {
  const [goals, setGoals] = useState(client.programGoals || '');
  const [details, setDetails] = useState(client.programDetails || '');
  const [photoURL, setPhotoURL] = useState(client.photoURL || '');
  const [clientType, setClientType] = useState<ClientType>(client.clientType || 'fitness');
  const [saving, setSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  useEffect(() => {
    setGoals(client.programGoals || '');
    setDetails(client.programDetails || '');
    setPhotoURL(client.photoURL || '');
    setClientType(client.clientType || 'fitness');
  }, [client]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      showToast('Image too large (max 2MB)', 'error');
      return;
    }

    setIsUploading(true);
    try {
      const storageRef = ref(storage, `profiles/${client.uid}/${file.name}_${Date.now()}`);
      await uploadBytes(storageRef, file);
      const downloadURL = await getDownloadURL(storageRef);
      setPhotoURL(downloadURL);
      showToast('Image uploaded!', 'success');
    } catch (error) {
      console.error('Error uploading image:', error);
      showToast('Failed to upload image', 'error');
    } finally {
      setIsUploading(false);
    }
  };

  const handleUpdate = async () => {
    const updates = sanitizeFirestorePayload({
      programGoals: goals,
      programDetails: details,
      photoURL: photoURL,
      clientType: clientType
    });
    const baseline = {
      programGoals: client.programGoals || '',
      programDetails: client.programDetails || '',
      photoURL: client.photoURL || '',
      clientType: client.clientType || 'fitness'
    };
    if (isDeepEqual(updates, baseline)) {
      showToast('No profile changes to sync.');
      return;
    }

    setSaving(true);
    try {
      const userDocRef = doc(db, 'users', client.uid);
      await updateDoc(userDocRef, updates)
        .catch(err => handleFirestoreError(err, OperationType.UPDATE, `users/${client.uid}`));
      onClientUpdated?.({ ...client, ...updates });
      showToast('Client profile and program updated!');
    } catch (error) {
      console.error('Error updating client:', error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-xl flex items-center gap-2">
          <Edit2 className="w-5 h-5 text-orange-500" />
          Athlete Profile
        </h3>
        <button
          onClick={handleUpdate}
          disabled={saving}
          className="bg-orange-500 text-white text-xs font-bold px-6 py-2.5 rounded-xl hover:bg-orange-600 disabled:opacity-50 transition-all shadow-lg shadow-orange-500/20"
        >
          {saving ? 'Saving...' : 'Sync Profile'}
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-8 items-start">
        <div className="relative group shrink-0">
          <div className="w-24 h-24 rounded-3xl overflow-hidden border-2 border-zinc-800 relative shadow-xl">
             {isUploading && (
               <div className="absolute inset-0 bg-black/80 flex items-center justify-center z-10">
                 <Loader2 className="w-6 h-6 text-orange-500 animate-spin" />
               </div>
             )}
             <img 
               src={getAvatarUrl(client.email || undefined, client.gender, photoURL)} 
               alt={client.displayName} 
               className="w-full h-full object-cover"
             />
          </div>
          <label className="absolute -bottom-2 -right-2 p-2.5 bg-zinc-800 text-orange-500 rounded-xl border border-white/10 cursor-pointer hover:bg-orange-500 hover:text-white transition-all shadow-2xl">
            <Camera className="w-3.5 h-3.5" />
            <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
          </label>
        </div>

        <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-4 w-full">
          <div className="space-y-1">
            <label className="text-[10px] text-zinc-500 uppercase font-bold tracking-widest">Photo Resource Link</label>
            <input 
              type="text" 
              value={photoURL}
              onChange={(e) => setPhotoURL(e.target.value)}
              placeholder="https://..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs focus:ring-1 focus:ring-orange-500 outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-zinc-500 uppercase font-bold tracking-widest">Client Type</label>
            <select
              value={clientType}
              onChange={(e) => setClientType(e.target.value as ClientType)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs focus:ring-1 focus:ring-orange-500 outline-none text-white font-bold"
            >
              <option value="fitness">Fitness</option>
              <option value="knee_injury">Knee Injury</option>
              <option value="back_injury">Back Injury</option>
              <option value="shoulder_injury">Shoulder Injury</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-zinc-500 uppercase font-bold tracking-widest">Athlete Program Status</label>
            <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-orange-500 font-bold uppercase">
              Elite Access Active
            </div>
          </div>
        </div>
      </div>
      
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <label className="text-[10px] text-zinc-500 uppercase font-bold tracking-widest">Program Goals</label>
          <textarea
            value={goals}
            onChange={(e) => setGoals(e.target.value)}
            placeholder="e.g. Weight loss, Muscle gain..."
            className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-sm focus:ring-1 focus:ring-orange-500 outline-none min-h-[100px]"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] text-zinc-500 uppercase font-bold tracking-widest">Intelligence Details</label>
          <textarea
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="e.g. 12-week hypertrophy block..."
            className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-sm focus:ring-1 focus:ring-orange-500 outline-none min-h-[100px]"
          />
        </div>
      </div>
    </div>
  );
}

function ClientUpcomingWorkouts({ client, refreshKey = 0 }: { client: UserProfile, refreshKey?: number }) {
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadWorkouts = useCallback(async (forceRefresh = false) => {
    if (!client.uid) return;
    setLoading(true);
    setError(null);
    try {
      const all = await fetchClientWorkouts(client.uid, forceRefresh);
      const data = all
        .filter(w => !!w.scheduledDate)
        .sort((a, b) => {
          const dateA = a.scheduledDate?.toString() || '';
          const dateB = b.scheduledDate?.toString() || '';
          return dateA.localeCompare(dateB);
        });
      setWorkouts(data);
    } catch (err) {
      console.error('Error fetching client workouts:', err);
      setError(getReadableFirestoreError(err));
    } finally {
      setLoading(false);
    }
  }, [client.uid]);

  useEffect(() => {
    loadWorkouts(refreshKey > 0);
  }, [loadWorkouts, refreshKey]);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-3xl overflow-hidden flex flex-col p-6 space-y-4 shadow-[0_20px_50px_rgba(0,0,0,0.3)]">
      <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-orange-500/10 rounded-xl text-orange-500">
            <Calendar className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-bold text-base text-white">Upcoming Target Schedule</h3>
            <p className="text-[10px] text-zinc-500 font-medium">Verify Google Calendar sync status for each assigned protocol.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => loadWorkouts(true)}
            disabled={loading}
            className="p-1.5 bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 rounded-lg text-zinc-400 hover:text-white transition-all disabled:opacity-50"
            title="Refresh workouts"
          >
            <RefreshCcw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
          </button>
          <span className="text-[9px] font-black uppercase text-zinc-400 bg-zinc-950 px-2.5 py-1 rounded-full border border-zinc-800 tracking-wider">
            {workouts.length} Scheduled
          </span>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs px-3 py-2 rounded-xl">
          {error}
        </div>
      )}

      <div className="divide-y divide-zinc-800/60 max-h-[380px] overflow-y-auto no-scrollbar">
        {loading ? (
          <div className="py-8 text-center text-xs text-zinc-500 italic">Retrieving synchronization status...</div>
        ) : workouts.length === 0 ? (
          <div className="py-12 text-center space-y-3">
            <div className="w-12 h-12 bg-zinc-950 border border-zinc-800 rounded-2xl flex items-center justify-center mx-auto text-zinc-700">
              <Calendar className="w-5 h-5" />
            </div>
            <p className="text-zinc-500 text-xs italic">No scheduled training sessions for this client.</p>
          </div>
        ) : (
          workouts.map((w) => {
            const status = w.calSyncStatus || 'not_connected';
            const syncError = w.calSyncError;
            
            return (
              <div key={w.id} className="py-3 flex items-center justify-between group first:pt-0 last:pb-0">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-white uppercase tracking-tight">
                      Week {w.weekNumber} • Day {w.dayNumber}
                    </span>
                    <span className="text-[10px] text-zinc-500 font-mono">
                      ({w.startTime || '09:00'}, {w.durationMinutes || 60}m)
                    </span>
                  </div>
                  <div className="text-[10px] text-zinc-400 font-semibold flex items-center gap-1">
                    <span>📅</span> {w.scheduledDate}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {status === 'synced' && (
                    <span 
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[9px] font-bold leading-none bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 uppercase tracking-widest"
                      title={`Synced! Google Event ID: ${w.calEventId || 'None'}`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      Synced ✓
                    </span>
                  )}
                  {status === 'not_connected' && (
                    <span 
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[9px] font-bold leading-none bg-zinc-950 border border-zinc-800 text-zinc-500 uppercase tracking-widest"
                      title="Client has not connected their Google Calendar yet."
                    >
                      Not Connected
                    </span>
                  )}
                  {status === 'error' && (
                    <span 
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[9px] font-bold leading-none bg-rose-500/15 border border-rose-500/30 text-rose-500 uppercase tracking-widest"
                      title={syncError || "Failed to create Google Calendar event."}
                    >
                      ⚠️ Sync Error
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function ClientHistory({ client }: { client: UserProfile }) {
  const [history, setHistory] = useState<Feedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async (forceRefresh = false) => {
    if (!client.uid) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchClientFeedback(client.uid, forceRefresh);
      setHistory(data);
    } catch (err) {
      console.error('Error fetching client history:', err);
      setError(getReadableFirestoreError(err));
    } finally {
      setLoading(false);
    }
  }, [client.uid]);

  useEffect(() => {
    loadHistory(false);
  }, [loadHistory]);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden flex flex-col h-full">
      <div className="p-6 border-b border-zinc-800 flex items-center justify-between">
        <h3 className="font-bold text-xl flex items-center gap-2">
          <Clock className="w-5 h-5 text-orange-500" />
          Client History
        </h3>
        <button
          onClick={() => loadHistory(true)}
          disabled={loading}
          className="p-2 bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-zinc-400 hover:text-white transition-all disabled:opacity-50"
          title="Refresh history"
        >
          <RefreshCcw className={cn("w-4 h-4", loading && "animate-spin")} />
        </button>
      </div>
      {error && (
        <div className="mx-6 mt-4 bg-red-500/10 border border-red-500/30 text-red-400 text-xs px-3 py-2 rounded-xl">
          {error}
        </div>
      )}
      <div className="flex-1 overflow-y-auto max-h-[500px] divide-y divide-zinc-800">
        {loading ? (
          <div className="p-8 text-center text-zinc-500">Loading history...</div>
        ) : history.length > 0 ? (
          history.map((fb) => (
            <div key={fb.id} className="p-4 hover:bg-zinc-800/50 transition-colors">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-orange-500 uppercase">Week {fb.weekNumber} • Day {fb.dayNumber}</span>
                <span className="text-[10px] text-zinc-500">{fb.createdAt?.toDate?.().toLocaleDateString()}</span>
              </div>
              <p className="text-sm text-zinc-300 italic">"{fb.clientNote || 'No note left'}"</p>
            </div>
          ))
        ) : (
          <div className="p-8 text-center text-zinc-500">No history yet.</div>
        )}
      </div>
    </div>
  );
}

function getYouTubeId(url: string) {
  if (!url) return null;
  
  // 1. Check for Shorts first: e.g. youtube.com/shorts/abc123xyz78
  const shortsReg = /\/shorts\/([^#\&\?\/]+)/;
  const shortsMatch = url.match(shortsReg);
  if (shortsMatch && shortsMatch[1].trim().length === 11) {
    return shortsMatch[1].trim();
  }
  
  // 2. Standard watch URL or youtu.be, embed, etc.
  const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
  const match = url.match(regExp);
  if (match && match[2].trim().length === 11) {
    return match[2].trim();
  }

  // 3. Fallback check for any 11-character string that might be just the ID itself
  const cleanUrl = url.trim();
  if (cleanUrl.length === 11 && !cleanUrl.includes('/') && !cleanUrl.includes('?')) {
    return cleanUrl;
  }
  
  return null;
}

function MacroCalculatorTool({ onApply, currentWeight, currentHeight, currentGender }: { onApply: (macros: { calories: number, protein: number, carbs: number, fats: number }) => void, currentWeight?: string, currentHeight?: string, currentGender?: string }) {
  const [weight, setWeight] = useState(currentWeight || '');
  const [height, setHeight] = useState(currentHeight || '');
  const [age, setAge] = useState('');
  const [gender, setGender] = useState<'male' | 'female'>(currentGender === 'female' ? 'female' : 'male');
  const [activityLevel, setActivityLevel] = useState(1.2);
  const [goal, setGoal] = useState<'lose' | 'maintain' | 'gain'>('maintain');

  const activities = [
    { label: 'Sedentary (Office job, little exercise)', value: 1.2 },
    { label: 'Lightly Active (1-3 days/week exercise)', value: 1.375 },
    { label: 'Moderately Active (3-5 days/week exercise)', value: 1.55 },
    { label: 'Very Active (6-7 days/week exercise)', value: 1.725 },
    { label: 'Extra Active (Athletic training/Elite)', value: 1.9 },
  ];

  const calculate = () => {
    const w = parseFloat(weight);
    const h = parseFloat(height);
    const a = parseInt(age);
    if (isNaN(w) || isNaN(h) || isNaN(a)) return;

    // Mifflin-St Jeor
    let bmr = (10 * w) + (6.25 * h) - (5 * a);
    bmr += (gender === 'male' ? 5 : -161);
    
    const tdee = bmr * activityLevel;
    let targetCalories = tdee;
    
    if (goal === 'lose') targetCalories -= 500;
    if (goal === 'gain') targetCalories += 500;

    // Macros: Protein 2.2g/kg (High for athletes), Fat 25% of cals, rest Carbs
    const protein = w * 2.2;
    const proteinCals = protein * 4;
    const fats = (targetCalories * 0.25) / 9;
    const fatsCals = fats * 9;
    const carbsCals = targetCalories - proteinCals - fatsCals;
    const carbs = Math.max(0, carbsCals / 4);

    onApply({
      calories: Math.round(targetCalories),
      protein: Math.round(protein),
      carbs: Math.round(carbs),
      fats: Math.round(fats)
    });
  };

  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-3xl p-6 space-y-4 shadow-2xl">
      <div className="flex items-center gap-2 mb-2">
        <Calculator className="w-4 h-4 text-orange-500" />
        <h4 className="text-xs font-black uppercase tracking-[0.2em] text-zinc-500 italic">Scientific Macro Estimator</h4>
      </div>
      
      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-1">
          <label className="text-[9px] font-black uppercase text-zinc-600 ml-1">Weight (kg)</label>
          <input 
            type="number" 
            className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs outline-none focus:border-orange-500"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label className="text-[9px] font-black uppercase text-zinc-600 ml-1">Height (cm)</label>
          <input 
            type="number" 
            className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs outline-none focus:border-orange-500"
            value={height}
            onChange={(e) => setHeight(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label className="text-[9px] font-black uppercase text-zinc-600 ml-1">Age</label>
          <input 
            type="number" 
            className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs outline-none focus:border-orange-500"
            value={age}
            onChange={(e) => setAge(e.target.value)}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className={cn(
          "flex-1 p-3 rounded-xl border border-zinc-800 text-center cursor-pointer transition-all",
          gender === 'male' ? "bg-orange-500 text-white border-orange-500" : "bg-zinc-950 text-zinc-500"
        )}>
          <input type="radio" className="hidden" checked={gender === 'male'} onChange={() => setGender('male')} />
          <span className="text-[10px] font-black uppercase tracking-widest">Male</span>
        </label>
        <label className={cn(
          "flex-1 p-3 rounded-xl border border-zinc-800 text-center cursor-pointer transition-all",
          gender === 'female' ? "bg-orange-500 text-white border-orange-500" : "bg-zinc-950 text-zinc-500"
        )}>
          <input type="radio" className="hidden" checked={gender === 'female'} onChange={() => setGender('female')} />
          <span className="text-[10px] font-black uppercase tracking-widest">Female</span>
        </label>
      </div>

      <div className="space-y-1">
        <label className="text-[9px] font-black uppercase text-zinc-600 ml-1">Activity Tier</label>
        <select 
          className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-[10px] text-zinc-400 outline-none focus:border-orange-500"
          value={activityLevel}
          onChange={(e) => setActivityLevel(parseFloat(e.target.value))}
        >
          {activities.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
        </select>
      </div>

      <div className="flex gap-2">
        {['lose', 'maintain', 'gain'].map((g) => (
          <button
            key={g}
            onClick={() => setGoal(g as any)}
            className={cn(
              "flex-1 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all",
              goal === g ? "bg-white text-zinc-950" : "bg-zinc-900 text-zinc-600 border border-zinc-800"
            )}
          >
            {g === 'lose' ? 'Cut' : g === 'maintain' ? 'Maintain' : 'Bulk'}
          </button>
        ))}
      </div>

      <button 
        onClick={calculate}
        className="w-full py-3 bg-orange-500 text-white rounded-xl font-bold text-[10px] uppercase tracking-widest hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20"
      >
        Analyze & Apply Targets
      </button>
    </div>
  );
}

function NutritionManager({ client, template, onSaveTemplate, showToast }: { client?: UserProfile, template?: NutritionTemplate, onSaveTemplate?: (t: NutritionTemplate) => void, showToast: (m: string, t?: 'success' | 'error') => void }) {

  const [activePlan, setActivePlan] = useState<NutritionPlan | null>(null);
  const [isEditing, setIsEditing] = useState(template ? true : false);
  const [saving, setSaving] = useState(false);
  const [analyzingFile, setAnalyzingFile] = useState(false);
  const [selectedDay, setSelectedDay] = useState(1);
  const [customTemplates, setCustomTemplates] = useState<NutritionTemplate[]>([]);
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);
  const [showMacroCalc, setShowMacroCalc] = useState(false);
  const [frequentFoods, setFrequentFoods] = useState<{ id: string, name: string, notes: string }[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [planDraft, setPlanDraft] = useState<Partial<NutritionPlan>>(template ? {
    name: template.name,
    description: template.description,
    targetMacros: template.targetMacros,
    guidelines: template.guidelines,
    plannedMeals: template.plannedMeals,
    isActive: true
  } : {
    name: '',
    description: '',
    targetMacros: { calories: 2000, protein: 150, carbs: 200, fats: 70 },
    guidelines: [],
    plannedMeals: [],
    recommendedFoods: [],
    restrictedFoods: [],
    isActive: true
  });

  const scaleMeals = (factor: number) => {
    if (!planDraft.plannedMeals) return;
    
    const newMeals = planDraft.plannedMeals.map(m => ({
      ...m,
      notes: m.notes.replace(/(\d+(\.\d+)?)\s*(g|ml|oz|cups|tbsp|tsp|pieces|eggs)/gi, (match, num, _, unit) => {
        const scaled = (parseFloat(num) * factor).toFixed(1);
        const finalVal = scaled.endsWith('.0') ? Math.round(parseFloat(scaled)) : scaled;
        return `${finalVal} ${unit}`;
      })
    }));
    
    setPlanDraft({...planDraft, plannedMeals: newMeals});
    showToast(`Quantities scaled by ${Math.round(factor * 100)}% to fit macro adjustments`);
  };

  useEffect(() => {
    let cancelled = false;
    fetchFrequentFoods()
      .then((data) => {
        if (!cancelled) setFrequentFoods(data);
      })
      .catch((error) => console.warn('Failed to fetch frequentFoods:', error));
    return () => { cancelled = true; };
  }, []);

  const updateFrequentFood = async (mealName: string, mealNotes: string) => {
    if (!mealName || mealName.length < 3) return;
    const q = query(collection(db, 'frequentFoods'), where('name', '==', mealName), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const docRef = doc(db, 'frequentFoods', snap.docs[0].id);
      await updateDoc(docRef, { usageCount: increment(1) });
    } else {
      await addDoc(collection(db, 'frequentFoods'), {
        userId: auth.currentUser?.uid,
        name: mealName,
        notes: mealNotes,
        usageCount: 1
      });
    }
    invalidateCache(CACHE_KEYS.FREQUENT_FOODS);
  };

  useEffect(() => {
    let cancelled = false;
    fetchNutritionTemplates()
      .then((data) => {
        if (!cancelled) setCustomTemplates(data);
      })
      .catch((error) => console.warn('Failed to fetch nutritionTemplates:', error));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!client?.uid) return;
    let cancelled = false;
    fetchClientActiveNutritionPlan(client.uid)
      .then((plan) => {
        if (cancelled) return;
        if (plan) {
          setActivePlan(plan);
          setPlanDraft(plan);
        } else {
          setActivePlan(null);
        }
      })
      .catch((error) => {
        console.error('Failed to load active nutrition plan:', error);
      });
    return () => { cancelled = true; };
  }, [client?.uid]);

  const [isCopyingDay, setIsCopyingDay] = useState(false);

  const copyDaySchedule = (targetDays: number[]) => {
    if (!planDraft.plannedMeals) return;
    
    // Get meals for current selected day
    const sourceMeals = planDraft.plannedMeals.filter(m => m.dayNumber === selectedDay);
    
    // Remote existing meals for target days
    const otherMeals = planDraft.plannedMeals.filter(m => !targetDays.includes(m.dayNumber));
    
    // Generate new meals for target days
    const replicatedMeals: any[] = [];
    targetDays.forEach(dayNum => {
      sourceMeals.forEach(m => {
        replicatedMeals.push({
          ...m,
          id: crypto.randomUUID(),
          dayNumber: dayNum
        });
      });
    });

    setPlanDraft({
      ...planDraft,
      plannedMeals: [...otherMeals, ...replicatedMeals]
    });
    
    showToast(`Schedule copied to Day(s) ${targetDays.join(', ')}`);
    setIsCopyingDay(false);
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setAnalyzingFile(true);
    try {
      const content = await getFileContentAsText(file);

      const analysis = await analyzeNutritionFile(content, file.name);
      if (analysis) {
        // Option to merge into specific day if it's a 1-day plan
        const isOneDayPlan = analysis.plannedMeals?.every(m => m.dayNumber === 1 || !m.dayNumber);
        
        if (isOneDayPlan && window.confirm(`This looks like a 1-day plan. Assign it specifically to Day ${selectedDay}?`)) {
          const currentMeals = planDraft.plannedMeals || [];
          const otherDaysMeals = currentMeals.filter(m => m.dayNumber !== selectedDay);
          const newDayMeals = analysis.plannedMeals.map(m => ({ ...m, id: crypto.randomUUID(), dayNumber: selectedDay }));
          
          setPlanDraft({
            ...planDraft,
            plannedMeals: [...otherDaysMeals, ...newDayMeals],
            targetMacros: analysis.targetMacros || planDraft.targetMacros,
            guidelines: [...(planDraft.guidelines || []), ...(analysis.guidelines || [])].filter((v, i, a) => a.indexOf(v) === i)
          });
        } else {
          setPlanDraft({
            ...planDraft,
            ...analysis,
            isActive: true
          });
        }
        showToast('Digitization complete!');
      } else {
        showToast('Extraction failed', 'error');
      }
    } catch (error) {
      console.error("Error analyzing nutrition file:", error);
      showToast('Error uploading/analyzing file', 'error');
    } finally {
      setAnalyzingFile(false);
      // Reset input
      event.target.value = '';
    }
  };

  const applyTemplate = (template: NutritionTemplate) => {
    setPlanDraft({
      ...planDraft,
      name: template.name,
      description: template.description,
      targetMacros: { ...template.targetMacros },
      guidelines: [...template.guidelines],
      plannedMeals: template.plannedMeals ? [...template.plannedMeals] : [],
      recommendedFoods: [],
      restrictedFoods: []
    });
    setIsEditing(true);
  };

  const handleSaveAsTemplate = async () => {
    if (!planDraft.name) {
      showToast('Please provide a name for the template', 'error');
      return;
    }
    
    setIsSavingTemplate(true);
    try {
      const templateData: any = {
        name: planDraft.name,
        description: planDraft.description || '',
        targetMacros: planDraft.targetMacros,
        guidelines: planDraft.guidelines || [],
        plannedMeals: planDraft.plannedMeals?.map(m => ({
          id: m.id,
          dayNumber: m.dayNumber,
          time: m.time,
          name: m.name,
          notes: m.notes
        }))
      };

      if (template?.id && !client) {
        // Update existing template in vault
        await updateDoc(doc(db, 'nutritionTemplates', template.id), sanitizeFirestorePayload({
          ...templateData,
          updatedAt: serverTimestamp()
        }));
        setCustomTemplates(prev => prev.map(t => t.id === template.id ? { ...t, ...templateData } : t));
        invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
        showToast('Nutrition protocol updated in Vault!');
        onSaveTemplate?.(templateData);
      } else {
        // Save as new template
        const ref = await addDoc(collection(db, 'nutritionTemplates'), sanitizeFirestorePayload({
          ...templateData,
          createdAt: serverTimestamp(),
          isCustom: true
        }));
        setCustomTemplates(prev => [{ ...templateData, id: ref.id, isCustom: true } as NutritionTemplate, ...prev]);
        invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
        showToast('Nutrition plan saved to Vault as template!');
      }
    } catch (error) {
      console.error("Error saving template:", error);
      showToast('Failed to save template to Vault', 'error');
    } finally {
      setIsSavingTemplate(false);
    }
  };

  const handleSavePlan = async () => {
    if (!client?.uid) return;
    if (activePlan && isDeepEqual(
      {
        name: planDraft.name,
        description: planDraft.description,
        targetMacros: planDraft.targetMacros,
        guidelines: planDraft.guidelines,
        plannedMeals: planDraft.plannedMeals,
      },
      {
        name: activePlan.name,
        description: activePlan.description,
        targetMacros: activePlan.targetMacros,
        guidelines: activePlan.guidelines,
        plannedMeals: activePlan.plannedMeals,
      }
    )) {
      showToast('No nutrition changes to save.');
      setIsEditing(false);
      return;
    }

    setSaving(true);
    try {
      // Deactivate old plans
      const q = query(collection(db, 'nutritionPlans'), where('clientId', '==', client.uid), where('isActive', '==', true));
      let oldPlans;
      try {
        oldPlans = await getDocs(q);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, 'nutritionPlans');
        return;
      }

      for (const d of oldPlans.docs) {
        try {
          await updateDoc(doc(db, 'nutritionPlans', d.id), { isActive: false });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `nutritionPlans/${d.id}`);
        }
      }

      const planData = sanitizeFirestorePayload({
        ...planDraft,
        clientId: client.uid,
        isActive: true,
        createdAt: serverTimestamp()
      });
      delete (planData as any).id;

      // Track frequent foods
      for (const meal of (planDraft.plannedMeals || [])) {
        updateFrequentFood(meal.name, meal.notes);
      }

      try {
        const docRef = await addDoc(collection(db, 'nutritionPlans'), planData);
        const savedPlan = { ...planData, id: docRef.id } as NutritionPlan;
        setActivePlan(savedPlan);
        setPlanDraft(savedPlan);
        invalidateClientCaches(client.uid);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'nutritionPlans');
      }

      showToast('Master Protocol assigned!');
      setIsEditing(false);
    } catch (error) {
      console.error("Error saving plan:", error);
      showToast('Failed to save plan', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePlan = async () => {
    if (!activePlan?.id || !window.confirm('Delete this athlete protocol?')) return;
    setDeleting(true);
    try {
      await deleteDoc(doc(db, 'nutritionPlans', activePlan.id));
      setActivePlan(null);
      if (client?.uid) invalidateClientCaches(client.uid);
      setIsEditing(false);
      showToast('Protocol removed.');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `nutritionPlans/${activePlan.id}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-2xl font-bold">{client ? 'Protocol Architect' : 'Protocol Master'}</h3>
          <p className="text-zinc-500 text-sm">
            {client ? `Design a scientific nutrition framework for ${client.displayName}.` : 'Create a master nutrition protocol for your Vault.'}
          </p>
        </div>
        {!isEditing && client && (
          <div className="flex gap-3">
            {activePlan && (
              <button 
                onClick={handleDeletePlan}
                className="px-6 py-3 border border-red-500/20 text-red-500/50 hover:bg-red-500/10 hover:text-red-500 rounded-2xl font-bold text-xs uppercase tracking-widest transition-all flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" />
                Discard
              </button>
            )}
            <button 
              onClick={() => setIsEditing(true)}
              className="px-6 py-3 bg-orange-500 text-white rounded-2xl font-bold text-xs uppercase tracking-widest hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20"
            >
              {activePlan ? 'Update Plan' : 'Create New Plan'}
            </button>
          </div>
        )}
      </div>

      <AnimatePresence mode="wait">
        {isEditing ? (
          <motion.div
            key="editing"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-8 bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 relative overflow-hidden"
          >
            {analyzingFile && (
              <div className="absolute inset-0 z-50 bg-zinc-900/80 backdrop-blur-sm flex flex-col items-center justify-center space-y-4">
                <div className="p-4 bg-orange-500 rounded-full shadow-lg shadow-orange-500/20">
                  <Loader2 className="w-8 h-8 text-white animate-spin" />
                </div>
                <div className="text-center">
                  <h3 className="text-lg font-black text-white uppercase tracking-tighter">AI Analysis in Progress</h3>
                  <p className="text-sm text-zinc-400 font-medium px-8">Extracting specific nutrition strategies, guidelines, and meal schedules from your document...</p>
                </div>
                <motion.div 
                  initial={{ width: 0 }}
                  animate={{ width: "200px" }}
                  transition={{ duration: 2, repeat: Infinity }}
                  className="h-1 bg-orange-500 rounded-full"
                />
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">AI Setup</label>
                    <div className="relative group">
                      <input 
                        type="file" 
                        id="nutrition-upload" 
                        className="hidden" 
                        accept="application/pdf,image/*,text/*,.xls,.xlsx,.csv"
                        onChange={handleFileUpload}
                        disabled={analyzingFile}
                      />
                      <label 
                        htmlFor="nutrition-upload"
                        className={cn(
                          "flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold transition-all cursor-pointer",
                          analyzingFile 
                            ? "bg-orange-500 text-white animate-pulse" 
                            : "bg-zinc-950 border border-dashed border-zinc-800 text-zinc-400 hover:text-white hover:border-orange-500"
                        )}
                      >
                        {analyzingFile ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                        {analyzingFile ? 'AI IS ANALYZING PLAN...' : 'Upload Plan (PDF/Img/Excel)'}
                      </label>
                    </div>
                  </div>
                    <div className="flex items-center gap-2 overflow-x-auto pb-2 -mx-1 px-1">
                      {[...NUTRITION_TEMPLATES, ...customTemplates].map(t => (
                        <button
                          key={t.id}
                          onClick={() => applyTemplate(t)}
                          className="flex-shrink-0 p-3 bg-zinc-950 border border-zinc-800 rounded-2xl text-left hover:border-orange-500 transition-all group min-w-[160px]"
                        >
                          <h4 className="font-bold text-[11px] group-hover:text-orange-500 transition-colors truncate">{t.name}</h4>
                          <p className="text-[9px] text-zinc-600 mt-0.5 line-clamp-1">{t.description}</p>
                        </button>
                      ))}
                    </div>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Plan Name</label>
                    <input 
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 transition-all"
                      value={planDraft.name}
                      onChange={(e) => setPlanDraft({...planDraft, name: e.target.value})}
                      placeholder="e.g. Lean Muscle Evolution"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Description</label>
                    <textarea 
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4 text-sm outline-none focus:ring-2 focus:ring-orange-500 transition-all min-h-[100px] resize-none"
                      value={planDraft.description}
                      onChange={(e) => setPlanDraft({...planDraft, description: e.target.value})}
                      placeholder="Overall strategy for this client..."
                    />
                  </div>
                </div>

                <div className="space-y-2 pt-4 border-t border-zinc-800">
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest flex items-center gap-2">
                      <Calendar className="w-3.5 h-3.5" />
                      Protocol Schedule
                    </label>
                    <div className="flex bg-zinc-950 p-1 rounded-xl border border-zinc-800">
                      {[1, 2, 3, 4, 5, 6, 7].map(day => {
                        const hasMealsForDay = planDraft.plannedMeals?.some(m => m.dayNumber === day);
                        return (
                          <button
                            key={day}
                            onClick={() => setSelectedDay(day)}
                            className={cn(
                              "w-8 h-8 rounded-lg text-[10px] font-black transition-all relative",
                              selectedDay === day 
                                ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" 
                                : "text-zinc-600 hover:text-zinc-400"
                            )}
                          >
                            D{day}
                            {hasMealsForDay && (
                              <div className="absolute top-1 right-1 w-1 h-1 bg-current rounded-full" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between ml-1 pt-2 bg-zinc-950/50 p-3 rounded-2xl border border-zinc-800/50">
                    <div className="flex items-center gap-3">
                      <span className="text-[10px] font-black text-zinc-400 uppercase tracking-widest">Day {selectedDay} Actions</span>
                      {selectedDay === 1 && (
                        <button 
                          onClick={() => {
                            if(window.confirm('Repeat Day 1 schedule across the entire week?')) {
                              copyDaySchedule([2, 3, 4, 5, 6, 7]);
                            }
                          }}
                          className="text-[9px] font-bold text-orange-500 bg-orange-500/10 px-2 py-1 rounded-lg border border-orange-500/20 hover:bg-orange-500 hover:text-white transition-all flex items-center gap-1"
                        >
                          <RefreshCcw className="w-3 h-3" />
                          Repeat Weekly
                        </button>
                      )}
                      <div className="flex items-center gap-1">
                        <button 
                          onClick={() => setIsCopyingDay(!isCopyingDay)}
                          className={cn(
                            "text-[9px] font-bold px-2 py-1 rounded-lg border transition-all flex items-center gap-1",
                            isCopyingDay 
                              ? "bg-zinc-800 text-white border-zinc-700" 
                              : "text-zinc-500 border-zinc-800 hover:bg-zinc-900"
                          )}
                        >
                          <Copy className="w-3 h-3" />
                          Copy to...
                        </button>
                        {isCopyingDay && (
                          <div className="flex items-center gap-1 animate-in slide-in-from-left-2 duration-200">
                             {[1, 2, 3, 4, 5, 6, 7].filter(d => d !== selectedDay).map(d => (
                               <button
                                 key={d}
                                 onClick={() => copyDaySchedule([d])}
                                 className="w-6 h-6 rounded-lg bg-zinc-900 border border-zinc-800 text-[8px] font-black text-zinc-500 hover:text-orange-500 hover:border-orange-500 transition-all"
                               >
                                 D{d}
                               </button>
                             ))}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-1 bg-zinc-950 p-1 rounded-xl border border-zinc-800">
                        <button 
                          onClick={() => scaleMeals(0.9)}
                          className="px-2 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[9px] font-black text-zinc-500 hover:text-red-500 transition-all"
                          title="Reduce all portion sizes by 10%"
                        >
                          -10%
                        </button>
                        <button 
                          onClick={() => scaleMeals(1.1)}
                          className="px-2 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[9px] font-black text-zinc-500 hover:text-green-500 transition-all"
                          title="Increase all portion sizes by 10%"
                        >
                          +10%
                        </button>
                      </div>
                      <button 
                        onClick={() => setPlanDraft({...planDraft, plannedMeals: [...(planDraft.plannedMeals || []), { id: crypto.randomUUID(), dayNumber: selectedDay, time: '08:00', name: '', notes: '' }]})}
                        className="text-[10px] text-orange-500 hover:text-orange-400 font-bold flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        Add Meal
                      </button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {(planDraft.plannedMeals || [])
                      .filter(m => !m.dayNumber || m.dayNumber === selectedDay)
                      .map((m, i) => {
                        const originalIndex = planDraft.plannedMeals?.findIndex(meal => meal.id === m.id) ?? -1;
                        return (
                          <div key={m.id} className="p-4 bg-zinc-950 border border-zinc-800 rounded-2xl space-y-3 group hover:border-orange-500/30 transition-all">
                            <div className="flex gap-2">
                              <input 
                                type="time"
                                className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[10px] text-zinc-400"
                                value={m.time}
                                onChange={(e) => {
                                  const newM = [...planDraft.plannedMeals!];
                                  newM[originalIndex].time = e.target.value;
                                  setPlanDraft({...planDraft, plannedMeals: newM});
                                }}
                              />
                              <input 
                                placeholder="Meal Name"
                                className="flex-1 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1 text-xs text-white outline-none focus:border-orange-500/50"
                                value={m.name}
                                onChange={(e) => {
                                  const newM = [...planDraft.plannedMeals!];
                                  newM[originalIndex].name = e.target.value;
                                  setPlanDraft({...planDraft, plannedMeals: newM});
                                }}
                              />
                              <button 
                                onClick={() => {
                                  const newM = planDraft.plannedMeals!.filter(meal => meal.id !== m.id);
                                  setPlanDraft({...planDraft, plannedMeals: newM});
                                }}
                                className="text-zinc-600 hover:text-red-500 transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            
                            {/* Frequent Food Suggestions */}
                            {frequentFoods.length > 0 && !m.name && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                <span className="text-[8px] font-black text-zinc-700 uppercase tracking-widest mr-1 mt-1">Frequent:</span>
                                {frequentFoods.map(ff => (
                                  <button
                                    key={ff.id}
                                    onClick={() => {
                                      const newM = [...planDraft.plannedMeals!];
                                      newM[originalIndex].name = ff.name;
                                      newM[originalIndex].notes = ff.notes;
                                      setPlanDraft({...planDraft, plannedMeals: newM});
                                    }}
                                    className="px-2 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[8px] font-bold text-zinc-500 hover:text-white hover:border-orange-500/50 transition-all"
                                  >
                                    {ff.name}
                                  </button>
                                ))}
                              </div>
                            )}

                            <input 
                              placeholder="Items/Notes (e.g. 3 eggs, 2 slices toast)"
                              className="w-full bg-zinc-900/50 border border-zinc-800/50 rounded-lg px-3 py-1 text-[10px] text-zinc-500 outline-none focus:border-orange-500/30"
                              value={m.notes}
                              onChange={(e) => {
                                const newM = [...planDraft.plannedMeals!];
                                newM[originalIndex].notes = e.target.value;
                                setPlanDraft({...planDraft, plannedMeals: newM});
                              }}
                            />
                          </div>
                      );
                    })}
                    {(planDraft.plannedMeals || []).filter(m => !m.dayNumber || m.dayNumber === selectedDay).length === 0 && (
                      <div className="py-8 text-center border border-dashed border-zinc-800 rounded-[32px]">
                        <p className="text-[10px] font-black text-zinc-700 uppercase tracking-widest italic">No meals configured for Day {selectedDay}</p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Daily Macro Targets</label>
                    <button 
                      onClick={() => setShowMacroCalc(!showMacroCalc)}
                      className={cn(
                        "flex items-center gap-2 px-3 py-1.5 rounded-xl text-[9px] font-black uppercase transition-all",
                        showMacroCalc ? "bg-orange-500 text-white" : "bg-zinc-950 border border-zinc-800 text-zinc-500 hover:text-white"
                      )}
                    >
                      <Calculator className="w-3 h-3" />
                      {showMacroCalc ? 'Close Calculator' : 'Scientific Macro Calculator'}
                    </button>
                  </div>

                  <AnimatePresence>
                    {showMacroCalc && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        className="overflow-hidden mb-6"
                      >
                        <MacroCalculatorTool 
                          currentWeight={client?.weight}
                          currentHeight={client?.height}
                          currentGender={client?.gender}
                          onApply={(macros) => {
                            setPlanDraft({...planDraft, targetMacros: macros});
                            setShowMacroCalc(false);
                            showToast('Precision targets updated!');
                          }}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <span className="text-[10px] font-bold text-zinc-600 uppercase ml-1">Calories</span>
                      <input 
                        type="number"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                        value={planDraft.targetMacros?.calories}
                        onChange={(e) => setPlanDraft({...planDraft, targetMacros: {...planDraft.targetMacros!, calories: Number(e.target.value)}})}
                      />
                    </div>
                    <div className="space-y-2">
                      <span className="text-[10px] font-bold text-zinc-600 uppercase ml-1">Protein (g)</span>
                      <input 
                        type="number"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                        value={planDraft.targetMacros?.protein}
                        onChange={(e) => setPlanDraft({...planDraft, targetMacros: {...planDraft.targetMacros!, protein: Number(e.target.value)}})}
                      />
                    </div>
                    <div className="space-y-2">
                      <span className="text-[10px] font-bold text-zinc-600 uppercase ml-1">Carbs (g)</span>
                      <input 
                        type="number"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                        value={planDraft.targetMacros?.carbs}
                        onChange={(e) => setPlanDraft({...planDraft, targetMacros: {...planDraft.targetMacros!, carbs: Number(e.target.value)}})}
                      />
                    </div>
                    <div className="space-y-2">
                      <span className="text-[10px] font-bold text-zinc-600 uppercase ml-1">Fats (g)</span>
                      <input 
                        type="number"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-3 text-sm outline-none focus:ring-1 focus:ring-orange-500"
                        value={planDraft.targetMacros?.fats}
                        onChange={(e) => setPlanDraft({...planDraft, targetMacros: {...planDraft.targetMacros!, fats: Number(e.target.value)}})}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-zinc-500 uppercase tracking-widest ml-1">Core Guidelines</label>
                  <div className="space-y-2">
                    {planDraft.guidelines?.map((g, i) => (
                      <div key={i} className="flex gap-2">
                        <input 
                          className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2 text-xs outline-none focus:ring-1 focus:ring-orange-500"
                          value={g}
                          onChange={(e) => {
                            const newG = [...planDraft.guidelines!];
                            newG[i] = e.target.value;
                            setPlanDraft({...planDraft, guidelines: newG});
                          }}
                        />
                        <button 
                          onClick={() => {
                            const newG = planDraft.guidelines!.filter((_, idx) => idx !== i);
                            setPlanDraft({...planDraft, guidelines: newG});
                          }}
                          className="p-2 text-zinc-600 hover:text-red-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                    <button 
                      onClick={() => setPlanDraft({...planDraft, guidelines: [...(planDraft.guidelines || []), '']})}
                      className="w-full py-2 border border-dashed border-zinc-800 rounded-xl text-[10px] font-bold text-zinc-500 hover:text-white transition-all flex items-center justify-center gap-2"
                    >
                      <Plus className="w-3 h-3" />
                      Add Guideline
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-4 pt-8 border-t border-zinc-800">
              {!client && template?.id && (
                <button
                  onClick={async () => {
                    if (window.confirm('Delete this master protocol from Vault permanently?')) {
                      try {
                        await deleteDoc(doc(db, 'nutritionTemplates', template.id));
                        setCustomTemplates(prev => prev.filter(t => t.id !== template.id));
                        invalidateCache(CACHE_KEYS.NUTRITION_TEMPLATES);
                        showToast('Protocol removed from Vault');
                        onSaveTemplate?.(null as any);
                      } catch (error) {
                        handleFirestoreError(error, OperationType.DELETE, `nutritionTemplates/${template.id}`);
                      }
                    }
                  }}
                  className="flex-1 py-4 border border-red-500/20 text-red-500/50 hover:bg-red-500/10 hover:text-red-500 rounded-2xl font-bold uppercase text-[10px] tracking-widest transition-all flex items-center justify-center gap-2"
                >
                  <Trash2 className="w-4 h-4" />
                  Delete from Vault
                </button>
              )}
              {client && (
                <button
                  onClick={handleDeletePlan}
                  disabled={deleting || !activePlan}
                  className="flex-1 py-4 border border-red-500/20 text-red-500/50 hover:bg-red-500/10 hover:text-red-500 rounded-2xl font-bold uppercase text-[10px] tracking-widest transition-all flex items-center justify-center gap-2"
                >
                  {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  Discard Current
                </button>
              )}
              {client && (
                <button
                  onClick={() => setIsEditing(false)}
                  className="flex-1 py-4 border border-zinc-800 rounded-2xl font-bold text-zinc-400 hover:bg-zinc-800 transition-all uppercase text-[10px] tracking-widest"
                >
                  Cancel
                </button>
              )}
              <button
                onClick={handleSaveAsTemplate}
                disabled={isSavingTemplate || saving}
                className="flex-1 py-4 bg-zinc-800 text-white rounded-2xl font-bold hover:bg-zinc-700 transition-all uppercase text-[10px] tracking-widest disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSavingTemplate ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
                {client ? 'Save to Vault' : 'Update Protocol'}
              </button>
              {client && (
                <button
                  onClick={handleSavePlan}
                  disabled={saving || isSavingTemplate || !planDraft.name}
                  className="flex-[2] py-4 bg-orange-500 text-white rounded-2xl font-bold hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20 uppercase text-[10px] tracking-widest flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Assign to Athlete
                </button>
              )}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="display"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
          >
            {activePlan ? (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-6">
                  <div className="bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 space-y-6">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-4">
                        <div className="p-3 bg-orange-500/10 rounded-2xl text-orange-500">
                          <Utensils className="w-6 h-6" />
                        </div>
                        <div>
                          <h4 className="text-xl font-bold text-white">{activePlan.name}</h4>
                          <p className="text-sm text-zinc-500">{activePlan.description}</p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-center">
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Calories</p>
                        <p className="text-2xl font-black text-white">{activePlan.targetMacros.calories}</p>
                      </div>
                      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-center">
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Protein</p>
                        <p className="text-2xl font-black text-blue-500">{activePlan.targetMacros.protein}g</p>
                      </div>
                      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-center">
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Carbs</p>
                        <p className="text-2xl font-black text-green-500">{activePlan.targetMacros.carbs}g</p>
                      </div>
                      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 text-center">
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-1">Fats</p>
                        <p className="text-2xl font-black text-orange-500">{activePlan.targetMacros.fats}g</p>
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <h5 className="text-xs font-bold text-zinc-500 uppercase tracking-widest">Protocol Schedule</h5>
                        <div className="flex bg-zinc-950 p-1 rounded-xl border border-zinc-800">
                          {[1, 2, 3, 4, 5, 6, 7].map(day => {
                            const hasMealsForDay = activePlan.plannedMeals?.some(m => m.dayNumber === day);
                            return (
                              <button
                                key={day}
                                onClick={() => setSelectedDay(day)}
                                className={cn(
                                  "w-8 h-8 rounded-lg text-[10px] font-black transition-all relative",
                                  selectedDay === day 
                                    ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" 
                                    : "text-zinc-600 hover:text-zinc-400"
                                )}
                              >
                                D{day}
                                {hasMealsForDay && (
                                  <div className="absolute top-1 right-1 w-1 h-1 bg-current rounded-full" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      
                      <div className="space-y-3">
                        {(activePlan.plannedMeals || [])
                          .filter(m => !m.dayNumber || m.dayNumber === selectedDay)
                          .sort((a, b) => a.time.localeCompare(b.time))
                          .map((m) => (
                            <div key={m.id} className="p-4 bg-zinc-950 border border-zinc-800 rounded-2xl flex items-center justify-between group">
                              <div className="flex items-center gap-4">
                                <div className="p-2 bg-zinc-900 rounded-lg text-[10px] font-mono text-orange-500">
                                  {m.time}
                                </div>
                                <div>
                                  <p className="text-sm font-bold text-white uppercase tracking-tight">{m.name}</p>
                                  <p className="text-xs text-zinc-500 italic">{m.notes}</p>
                                </div>
                              </div>
                              {m.isCompleted && (
                                <div className="p-1 px-2 bg-green-500/10 text-green-500 text-[8px] font-black uppercase rounded border border-green-500/20">
                                  Logged
                                </div>
                              )}
                            </div>
                          ))}
                        {(activePlan.plannedMeals || []).filter(m => !m.dayNumber || m.dayNumber === selectedDay).length === 0 && (
                          <div className="py-12 text-center border border-dashed border-zinc-800 rounded-[32px]">
                            <Utensils className="w-8 h-8 text-zinc-800 mx-auto mb-2 opacity-30" />
                            <p className="text-[10px] font-black text-zinc-700 uppercase tracking-widest italic">Rest phase or unconfigured Day {selectedDay}</p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-4">
                      <h5 className="text-xs font-bold text-zinc-500 uppercase tracking-widest">General Guidelines</h5>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {activePlan.guidelines.map((g, i) => (
                          <div key={i} className="flex items-center gap-3 bg-zinc-950/50 p-3 rounded-xl border border-zinc-800">
                            <div className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                            <span className="text-sm text-zinc-300">{g}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-6">
                  <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-orange-500" />
                      <h4 className="font-bold text-sm uppercase tracking-widest text-zinc-500">Coach Insights</h4>
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed italic">
                      "This plan is designed to optimize their hormonal profile while maintaining a steady caloric deficit. Ensure they are tracking fiber intake alongside these macros."
                    </p>
                  </div>

                  <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4">
                    <h4 className="font-bold text-sm uppercase tracking-widest text-zinc-500">Recently Logged</h4>
                    <div className="text-xs text-zinc-500">
                      Feature coming soon: Visual sync between this plan and their actual logged meals.
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-zinc-900/50 border border-dashed border-zinc-800 rounded-[32px] p-24 text-center space-y-6">
                <div className="p-6 bg-zinc-900 rounded-full border border-zinc-800 inline-block">
                  <Utensils className="w-12 h-12 text-zinc-800" />
                </div>
                <div className="max-w-md mx-auto space-y-2">
                  <h4 className="text-xl font-bold">No High-Performance Plan Set</h4>
                  <p className="text-sm text-zinc-500">
                    Assign a structured nutrition strategy to help {client.displayName} reach their goals faster.
                  </p>
                </div>
                <button 
                  onClick={() => setIsEditing(true)}
                  className="px-8 py-4 bg-orange-500 text-white rounded-2xl font-bold text-sm hover:bg-orange-600 transition-all"
                >
                  Start Nutrition Planning
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function WorkoutManager({ client, clients, initialDate, initialWorkout, onSave, onWorkoutMutated, showToast, confirmAction }: { client: UserProfile, clients: UserProfile[], initialDate?: Date, initialWorkout?: Workout, onSave?: () => void, onWorkoutMutated?: () => void, showToast: (m: string, t?: 'success' | 'error') => void, confirmAction: (t: string, m: string, c: () => void) => void }) {
  const [week, setWeek] = useState(initialWorkout?.weekNumber || 1);
  const [day, setDay] = useState(initialWorkout?.dayNumber || 1);
  const [scheduledDate, setScheduledDate] = useState<string>(
    initialWorkout?.scheduledDate || (initialDate ? format(initialDate, 'yyyy-MM-dd') : '')
  );
  const [startTime, setStartTime] = useState(initialWorkout?.startTime || '09:00');
  const [durationMinutes, setDurationMinutes] = useState(initialWorkout?.durationMinutes || 60);
  const [syncToCalendar, setSyncToCalendar] = useState(!!client?.googleCalTokens?.access_token);

  useEffect(() => {
    setSyncToCalendar(!!client?.googleCalTokens?.access_token);
  }, [client?.googleCalTokens]);

  const [exercises, setExercises] = useState<Exercise[]>(
    initialWorkout?.exercises || [{ name: '', youtubeLink: '', sets: 3, reps: '12', weight: '', rest: '60s', coachNote: '' }]
  );
  const [expandedIndex, setExpandedIndex] = useState<number | null>(0);
  const [templates, setTemplates] = useState<WorkoutTemplate[]>([]);
  const [dbProgramTemplates, setDbProgramTemplates] = useState<ProgramTemplate[]>([]);
  const [vaultWorkoutTab, setVaultWorkoutTab] = useState<'custom' | 'curated' | 'programs'>('custom');
  const [saving, setSaving] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateCategory, setTemplateCategory] = useState('General');
  const [templateDescription, setTemplateDescription] = useState('');
  const [filterCategory, setFilterCategory] = useState('All');
  const [workoutNotes, setWorkoutNotes] = useState(initialWorkout?.notes || '');
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchResults, setGlobalSearchResults] = useState<{title: string, url: string}[]>([]);
  const [isGlobalSearching, setIsGlobalSearching] = useState(false);
  const [activeVideo, setActiveVideo] = useState<{ url: string, title?: string } | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [showAddExerciseFromVaultModal, setShowAddExerciseFromVaultModal] = useState(false);
  const [vaultExerciseTab, setVaultExerciseTab] = useState<'custom' | 'curated' | 'programs'>('custom');
  const [selectedVaultProtocolId, setSelectedVaultProtocolId] = useState<string>('');
  const [selectedProgramWeekIdx, setSelectedProgramWeekIdx] = useState<number>(0);

  // New interactive Video Search Modal states
  const [videoSearchConfig, setVideoSearchConfig] = useState<{
    isOpen: boolean;
    exerciseName: string;
    currentUrl: string;
    onSelect: (url: string) => void;
  } | null>(null);
  const [modalSearchQuery, setModalSearchQuery] = useState('');
  const [modalSearchResults, setModalSearchResults] = useState<{title: string, url: string, channel?: string}[]>([]);
  const [isModalSearching, setIsModalSearching] = useState(false);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [selectedProgramDayIdx, setSelectedProgramDayIdx] = useState<number>(0);

  const downloadActiveAsWordDoc = () => {
    const protocolName = `${client?.displayName || 'Athlete'} — Week ${week} Day ${day} Workout`;
    const sections = [
      {
        name: "Instructions & Notes",
        exercises: workoutNotes ? [workoutNotes] : ["No general instructions provided."]
      },
      {
        name: "Exercises",
        exercises: exercises.filter(e => e.name.trim() !== '').map((e: any) => 
          `${e.name} — ${e.sets} sets x ${e.reps} reps (Rest: ${e.rest || '60s'})${e.weight ? `, Weight: ${e.weight}` : ''}${e.coachNote ? ` | Note: ${e.coachNote}` : ''}`
        )
      }
    ];

    const dateStr = format(new Date(), 'MMMM d, yyyy');
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>${protocolName}</title>
        <style>
          body {
            font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
            line-height: 1.6;
            color: #1a1a1a;
            margin: 40px;
          }
          .header-box {
            border-bottom: 3px solid #ea580c;
            padding-bottom: 12px;
            margin-bottom: 30px;
          }
          h1 {
            font-size: 26pt;
            color: #ea580c; /* Brand orange color */
            margin: 0 0 6px 0;
            font-weight: bold;
          }
          .subtitle {
            font-size: 11pt;
            color: #71717a;
            margin: 0;
            text-transform: uppercase;
            letter-spacing: 1px;
          }
          h2 {
            font-size: 16pt;
            color: #27272a;
            margin-top: 35px;
            margin-bottom: 15px;
            border-left: 5px solid #ea580c;
            padding-left: 12px;
            font-weight: bold;
          }
          ul {
            margin-top: 5px;
            margin-bottom: 25px;
            padding-left: 24px;
          }
          li {
            margin-bottom: 10px;
            font-size: 11pt;
            color: #3f3f46;
          }
          .footer {
            margin-top: 60px;
            border-top: 1px solid #e4e4e7;
            padding-top: 20px;
            font-size: 9pt;
            font-style: italic;
            color: #71717a;
            text-align: center;
          }
        </style>
      </head>
      <body>
        <div class="header-box">
          <h1>${protocolName}</h1>
          <p class="subtitle">Fit with Nik — Private Client Protocol</p>
        </div>
        
        ${sections.map(section => `
          <h2>${section.name}</h2>
          <ul>
            ${(section.exercises || []).map((exercise: string) => `
              <li>${exercise}</li>
            `).join('')}
          </ul>
        `).join('')}
        
        <div class="footer">
          Generated via Coach Admin Dashboard on ${dateStr}
        </div>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff' + htmlContent], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeFilename = protocolName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    link.download = `${safeFilename}_protocol.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('Active Workout Protocol downloaded as Microsoft Word document ✓', 'success');
  };

  // Google Sheets import flow states
  const [activeVaultTab, setActiveVaultTab] = useState<'vault' | 'archive' | 'sheets'>('vault');
  const [googleSheetUrl, setGoogleSheetUrl] = useState('');
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);
  const [isFetchingSheet, setIsFetchingSheet] = useState(false);
  const [parsedProgram, setParsedProgram] = useState<any | null>(null);
  const [availableSheets, setAvailableSheets] = useState<{title: string}[]>([]);
  const [selectedSheetName, setSelectedSheetName] = useState('');
  const [importStep, setImportStep] = useState<'url' | 'sheets_list' | 'preview'>('url');
  const [selectedDayToImport, setSelectedDayToImport] = useState<number>(1);

  const handleConnectAndLoadSheets = async () => {
    if (!googleSheetUrl.trim()) {
      showToast("Please paste a valid Google Sheet URL first.", "error");
      return;
    }
    const match = googleSheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match || !match[1]) {
      showToast("Invalid Google Sheets URL structure.", "error");
      return;
    }
    const spreadsheetId = match[1];
    setIsFetchingSheet(true);

    let token = googleAccessToken;
    try {
      if (!token) {
        const provider = new GoogleAuthProvider();
        provider.addScope('https://www.googleapis.com/auth/spreadsheets.readonly');
        const result = await signInWithPopup(auth, provider);
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          token = credential.accessToken;
          setGoogleAccessToken(token);
        } else {
          throw new Error("Could not obtain Google Access Token.");
        }
      }

      // Fetch spreadsheet sheets
      const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) {
        if (res.status === 401) {
          // Token expired, clear token and suggest logging in again
          setGoogleAccessToken(null);
          throw new Error("Authentication session expired. Please click 'Connect & Load Sheet' again to sign in.");
        }
        throw new Error("Could not retrieve spreadsheet metadata. Verify the sheet is viewable or belongs to your connected Google Account.");
      }
      const data = await res.json();
      const sheets = data.sheets?.map((s: any) => s.properties) || [];
      setAvailableSheets(sheets);
      if (sheets.length > 0) {
        setSelectedSheetName(sheets[0].title);
        setImportStep('sheets_list');
      } else {
        throw new Error("No sheets/tabs found in this spreadsheet.");
      }
    } catch (error: any) {
      console.error(error);
      showToast(error.message || "Failed to retrieve directory structure or connect with Google Sheets.", "error");
    } finally {
      setIsFetchingSheet(false);
    }
  };

  const handleImportSheetTab = async () => {
    if (!googleSheetUrl.trim() || !selectedSheetName) return;
    const match = googleSheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match || !match[1]) return;
    const spreadsheetId = match[1];

    setIsFetchingSheet(true);
    try {
      const range = `${encodeURIComponent(selectedSheetName)}!A1:Z200`;
      const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}`, {
        headers: { Authorization: `Bearer ${googleAccessToken}` }
      });
      if (!res.ok) {
        throw new Error("Could not fetch cell contents for the selected tab.");
      }
      const data = await res.json();
      if (!data.values || data.values.length === 0) {
        throw new Error("The selected tab contains no data content.");
      }

      // Convert cells to CSV representation
      const csvContent = data.values.map((row: any[]) => 
        row.map(val => `"${(val || '').toString().replace(/"/g, '""')}"`).join(',')
      ).join('\n');

      // Send to parse endpoint
      showToast("Analyzing training protocol layout...", "success");
      const parseResult = await parseWorkoutFile(csvContent, `${selectedSheetName}`);
      if (parseResult) {
        setParsedProgram(parseResult);
        setSelectedDayToImport(1);
        setImportStep('preview');
        showToast("Training protocol parsed successfully by AI!", "success");
      } else {
        throw new Error("AI parsing engine returned an empty response.");
      }
    } catch (error: any) {
      console.error(error);
      showToast(error.message || "Failed to parse Google Sheet.", "error");
    } finally {
      setIsFetchingSheet(false);
    }
  };

  const handleApplyParsedToWorkout = () => {
    if (!parsedProgram) return;
    const days = parsedProgram.weeks?.[0]?.days || [];
    const targetDay = days.find((d: any) => d.dayNumber === selectedDayToImport) || days[0];
    if (!targetDay || !targetDay.exercises || targetDay.exercises.length === 0) {
      showToast("No training exercises found to import from this segment.", "error");
      return;
    }
    setExercises(targetDay.exercises);
    if (parsedProgram.description || parsedProgram.name) {
      setWorkoutNotes((prev) => {
        const customHeader = `--- ${parsedProgram.name} ---\n${parsedProgram.description || ''}\n\n`;
        return prev ? `${customHeader}${prev}` : customHeader;
      });
    }
    setExpandedIndex(0);
    setShowTemplateModal(false);
    showToast(`Imported ${targetDay.exercises.length} exercises from ${targetDay.label || 'Sheet'}!`);
    // Reset sheet states
    setParsedProgram(null);
    setGoogleSheetUrl('');
    setImportStep('url');
  };

  const handleSaveParsedAsTemplate = async () => {
    if (!parsedProgram) return;
    setSaving(true);
    try {
      const days = parsedProgram.weeks?.[0]?.days || [];
      const targetDay = days.find((d: any) => d.dayNumber === selectedDayToImport) || days[0];
      const exerList = targetDay?.exercises || [];
      if (exerList.length === 0) {
        showToast("No exercise items to save in this strategy segment.", "error");
        setSaving(false);
        return;
      }

      const templatePayload = sanitizeFirestorePayload({
        name: `${parsedProgram.name || "Google Sheet Protocol"} - ${targetDay?.label || "Day " + selectedDayToImport}`,
        category: parsedProgram.category || "General",
        description: parsedProgram.description || "Imported coaching protocol from Google Sheets.",
        notes: parsedProgram.description || "",
        exercises: exerList,
        createdAt: serverTimestamp(),
        type: 'workout'
      });

      const tmplRef = await addDoc(collection(db, 'templates'), templatePayload)
        .catch(err => handleFirestoreError(err, OperationType.CREATE, 'templates'));
      if (tmplRef) {
        setTemplates(prev => [{ ...templatePayload, id: tmplRef.id, createdAt: new Date() } as WorkoutTemplate, ...prev]);
      }
      invalidateCache(CACHE_KEYS.TEMPLATES);

      showToast("Protocol saved into Vault successfully!", "success");
      // Switch tab back to list
      setActiveVaultTab('vault');
      setParsedProgram(null);
      setGoogleSheetUrl('');
      setImportStep('url');
    } catch (err) {
      console.error(err);
      showToast("Failed to commit protocol to Vault.", "error");
    } finally {
      setSaving(false);
    }
  };

  const categories = ['All', 'General', 'Strength', 'Hypertrophy', 'Mobility', 'Flexibility', 'HIIT', 'Resistance Band'];

  useEffect(() => {
    setWeek(initialWorkout?.weekNumber || 1);
    setDay(initialWorkout?.dayNumber || 1);
    setScheduledDate(initialWorkout?.scheduledDate || (initialDate ? format(initialDate, 'yyyy-MM-dd') : ''));
    setExercises(initialWorkout?.exercises || [{ name: '', youtubeLink: '', sets: 3, reps: '12', weight: '', rest: '60s', coachNote: '' }]);
    setWorkoutNotes(initialWorkout?.notes || '');
    setExpandedIndex(0);
  }, [initialWorkout, initialDate]);

  const [libraryExercises, setLibraryExercises] = useState<ExerciseLibraryItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([fetchAllTemplates(), fetchExerciseLibrary()])
      .then(([tmplRes, libRes]) => {
        if (cancelled) return;
        if (tmplRes.status === 'fulfilled') {
          const allTemplates = tmplRes.value as any[];
          setTemplates(allTemplates.filter(t => !('weeks' in t)));
          setDbProgramTemplates(allTemplates.filter(t => 'weeks' in t));
        }
        if (libRes.status === 'fulfilled') {
          setLibraryExercises(libRes.value);
        }
      })
      .catch((err) => console.warn('WorkoutManager catalog fetch failed:', err));
    return () => { cancelled = true; };
  }, []);

  const allVaultExercises = useMemo(() => {
    return extractAllVaultExercises(templates, WORKOUT_TEMPLATES, WEEKLY_PROGRAMS, libraryExercises);
  }, [templates, libraryExercises]);

  const addExercise = () => {
    const newIdx = exercises.length;
    setExercises([...exercises, { name: '', youtubeLink: '', sets: 3, reps: '12', weight: '', rest: '60s', coachNote: '', block: 'Conditioning' }]);
    setExpandedIndex(newIdx);
  };

  const removeExercise = (index: number) => {
    setExercises(exercises.filter((_, i) => i !== index));
    if (expandedIndex === index) setExpandedIndex(null);
  };

  const updateExercise = (index: number, field: keyof Exercise, value: any) => {
    const newExercises = [...exercises];
    const currentEx = newExercises[index];
    newExercises[index] = { ...currentEx, [field]: value };

    if (field === 'name' && typeof value === 'string' && value.trim().length >= 3) {
      const match = findVaultExerciseMatch(value, allVaultExercises);
      if (match && isDirectVideoLink(match.youtubeLink)) {
        if (!isDirectVideoLink(currentEx.youtubeLink)) {
          newExercises[index].youtubeLink = match.youtubeLink;
          if (!newExercises[index].coachNote && match.coachNote) {
            newExercises[index].coachNote = match.coachNote;
          }
          if (match.block) newExercises[index].block = match.block;
        }
      }
    }

    setExercises(newExercises);
  };

  const handleAutoLinkVaultExercises = () => {
    const { enriched, matchCount } = enrichExercisesWithVault(exercises, allVaultExercises);
    setExercises(enriched);
    saveExercisesToGlobalLibrary(enriched, `${client.displayName || 'Client'} Workout`);
    invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);
    if (matchCount > 0) {
      showToast(`Linked ${matchCount} exercise${matchCount === 1 ? '' : 's'} with video links from your Vault!`, 'success');
    } else {
      showToast('All exercises already linked or no matching Vault video links found.', 'success');
    }
  };

  const handleSearchVideos = async (name: string) => {
    if (!name.trim()) return;
    setIsGlobalSearching(true);
    setGlobalSearchResults([]);
    
    try {
      const results = await searchExerciseVideos(name);
      setGlobalSearchResults(results);
    } catch (error) {
      console.error('Error searching videos:', error);
    } finally {
      setIsGlobalSearching(false);
    }
  };

  const openVideoSearchModal = (config: { exerciseName: string; currentUrl: string; onSelect: (url: string) => void }) => {
    setVideoSearchConfig({
      isOpen: true,
      ...config
    });
    setModalSearchQuery(config.exerciseName);
    setModalSearchResults([]);
    setIsModalSearching(false);
    setPreviewingId(null);
    
    if (config.exerciseName.trim()) {
      handleModalSearch(config.exerciseName);
    }
  };

  const handleModalSearch = async (queryText: string) => {
    if (!queryText.trim()) return;
    setIsModalSearching(true);
    setModalSearchResults([]);
    setPreviewingId(null);
    try {
      const results = await searchExerciseVideos(queryText);
      setModalSearchResults(results || []);
    } catch (error) {
      console.error("Error in modal video search:", error);
    } finally {
      setIsModalSearching(false);
    }
  };

  const handleAddFromSearch = (video: { title: string, url: string }) => {
    const newIdx = exercises.length;
    const newEx: Exercise = { 
      name: video.title, 
      youtubeLink: video.url, 
      sets: 3, 
      reps: '12', 
      weight: '', 
      rest: '60s', 
      coachNote: '',
      block: 'Conditioning'
    };
    setExercises([...exercises, newEx]);
    setExpandedIndex(newIdx);
    showToast(`Added ${video.title}`);
  };

  const moveExercise = (index: number, direction: 'up' | 'down') => {
    const newExercises = [...exercises];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= newExercises.length) return;
    
    [newExercises[index], newExercises[targetIndex]] = [newExercises[targetIndex], newExercises[index]];
    setExercises(newExercises);
    if (expandedIndex === index) setExpandedIndex(targetIndex);
    else if (expandedIndex === targetIndex) setExpandedIndex(index);
  };

  const handleSaveWorkout = async () => {
    const cleanExercises = exercises.filter(e => e.name.trim() !== '');
    const { enriched: finalExercises } = enrichExercisesWithVault(cleanExercises, allVaultExercises);

    if (initialWorkout?.id) {
      const currentComparable = {
        weekNumber: week,
        dayNumber: day,
        exercises: finalExercises,
        notes: workoutNotes,
        scheduledDate: scheduledDate || null,
        startTime: startTime,
        durationMinutes: durationMinutes,
      };
      const originalComparable = {
        weekNumber: initialWorkout.weekNumber,
        dayNumber: initialWorkout.dayNumber,
        exercises: initialWorkout.exercises || [],
        notes: initialWorkout.notes || '',
        scheduledDate: initialWorkout.scheduledDate || null,
        startTime: initialWorkout.startTime || '09:00',
        durationMinutes: initialWorkout.durationMinutes || 60,
      };
      if (isDeepEqual(currentComparable, originalComparable)) {
        showToast('No changes to save.');
        return;
      }
    }

    setSaving(true);
    try {
      // Sync exercises into Global Exercise Library on explicit save
      saveExercisesToGlobalLibrary(finalExercises, `${client.displayName || 'Client'} Workout`);
      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);

      const workoutData = sanitizeFirestorePayload({
        clientId: client.uid,
        weekNumber: week,
        dayNumber: day,
        exercises: finalExercises,
        notes: workoutNotes,
        scheduledDate: scheduledDate || null,
        startTime: startTime,
        durationMinutes: durationMinutes,
        updatedAt: serverTimestamp()
      });

      let workoutIdSaved = initialWorkout?.id || '';

      if (initialWorkout?.id) {
        await updateDoc(doc(db, 'workouts', initialWorkout.id), workoutData)
          .catch(err => handleFirestoreError(err, OperationType.UPDATE, 'workouts'));
      } else {
        const docRef = await addDoc(collection(db, 'workouts'), sanitizeFirestorePayload({
          ...workoutData,
          createdAt: serverTimestamp()
        })).catch(err => handleFirestoreError(err, OperationType.CREATE, 'workouts'));
        
        if (docRef) {
          workoutIdSaved = docRef.id;
        }

        // Automated Milestone: New activity assigned
        const adminProfile = await fetchAdminProfile();
        const adminUid = adminProfile?.uid || auth.currentUser?.uid || 'admin';

        await addDoc(collection(db, 'messages'), {
          senderId: adminUid,
          receiverId: client.uid,
          participants: [adminUid, client.uid],
          text: `Hey! I've just assigned a new activity for you: Week ${week}, Day ${day}. Let's get to work! 🚀`,
          isRead: false,
          type: 'motivation',
          createdAt: serverTimestamp()
        });

        triggerPushNotification(
          client.uid, 
          'New Workout Assigned!', 
          `Coach Nik just assigned a new activity for you. Check it out! 🚀`,
          { type: 'workout', week, day }
        );
      }

      invalidateClientCaches(client.uid);
      onWorkoutMutated?.();

      if (syncToCalendar && scheduledDate && workoutIdSaved) {
        try {
          const syncRes = await fetch('/api/create-cal-event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientUid: client.uid,
              workoutId: workoutIdSaved,
              workoutName: `Week ${week}, Day ${day}`,
              date: scheduledDate,
              startTime: startTime,
              durationMinutes: durationMinutes,
              notes: workoutNotes
            })
          });
          const syncData = await syncRes.json();
          if (syncData.status === 'not_connected') {
            showToast('Workout saved. Note: client has not connected Google Calendar.', 'success');
          } else if (syncRes.ok) {
            console.log('[Google Cal] Synced successfully:', syncData);
          } else {
            console.error('[Google Cal] Failed calendar sync:', syncData);
          }
        } catch (syncErr) {
          console.error('[Google Cal] Sync request caught exception:', syncErr);
        }
      }

      if (!onSave) {
        showToast(initialWorkout?.id ? 'Workout updated successfully!' : 'Workout assigned successfully!', 'success');
      } else {
        onSave();
      }
    } catch (error) {
      console.error('Error saving workout:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteWorkout = async () => {
    if (!initialWorkout?.id) return;
    
    confirmAction(
      'Delete Workout',
      'Are you sure you want to delete this scheduled workout?',
      async () => {
        setSaving(true);
        try {
          await deleteDoc(doc(db, 'workouts', initialWorkout.id))
            .catch(err => handleFirestoreError(err, OperationType.DELETE, `workouts/${initialWorkout.id}`));
          invalidateClientCaches(client.uid);
          onWorkoutMutated?.();
          onSave?.();
        } catch (error) {
          console.error('Error deleting workout:', error);
          showToast('Failed to delete workout', 'error');
        } finally {
          setSaving(false);
        }
      }
    );
  };

  const handleSaveTemplate = async () => {
    if (!templateName.trim()) return;
    setSaving(true);
    try {
      const cleanExs = exercises.filter(e => e.name.trim() !== '');
      const { enriched: finalExercises } = enrichExercisesWithVault(cleanExs, allVaultExercises);
      
      saveExercisesToGlobalLibrary(finalExercises, templateName);
      invalidateCache(CACHE_KEYS.EXERCISE_LIBRARY);

      const payload = sanitizeFirestorePayload({
        name: templateName,
        category: templateCategory,
        description: templateDescription,
        notes: workoutNotes,
        exercises: finalExercises,
        createdAt: serverTimestamp(),
        type: 'workout'
      });
      const ref = await addDoc(collection(db, 'templates'), payload)
        .catch(err => handleFirestoreError(err, OperationType.CREATE, 'templates'));
      if (ref) {
        setTemplates(prev => [{ ...payload, id: ref.id, createdAt: new Date() } as WorkoutTemplate, ...prev]);
      }
      invalidateCache(CACHE_KEYS.TEMPLATES);
      setTemplateName('');
      setTemplateDescription('');
      setShowTemplateModal(false);
      showToast('Template saved!');
    } catch (error) {
      console.error('Error saving template:', error);
    } finally {
      setSaving(false);
    }
  };

  const importTemplate = (template: WorkoutTemplate) => {
    setExercises(template.exercises);
    setWorkoutNotes(template.notes || '');
    setExpandedIndex(0);
  };

  const duplicateTemplate = async (template: WorkoutTemplate) => {
    setSaving(true);
    try {
      const payload = sanitizeFirestorePayload({
        ...template,
        name: `${template.name} (Copy)`,
        createdAt: serverTimestamp(),
        type: 'workout'
      });
      delete (payload as any).id;
      const ref = await addDoc(collection(db, 'templates'), payload)
        .catch(err => handleFirestoreError(err, OperationType.CREATE, 'templates'));
      if (ref) {
        setTemplates(prev => [{ ...payload, id: ref.id, createdAt: new Date() } as WorkoutTemplate, ...prev]);
      }
      invalidateCache(CACHE_KEYS.TEMPLATES);
      showToast('Template duplicated!');
    } catch (error) {
      console.error('Error duplicating template:', error);
    } finally {
      setSaving(false);
    }
  };

  const deleteTemplate = async (id: string) => {
    confirmAction(
      'Strategy Deletion',
      'Are you sure you want to permanently expunge this protocol from the Vault?',
      async () => {
        try {
          await deleteDoc(doc(db, 'templates', id)).catch(err => handleFirestoreError(err, OperationType.DELETE, `templates/${id}`));
          setTemplates(prev => prev.filter(t => t.id !== id));
          invalidateCache(CACHE_KEYS.TEMPLATES);
          showToast('Template successfully removed from Vault');
        } catch (error) {
          console.error('Error deleting template:', error);
          showToast('Failed to expunge strategy', 'error');
        }
      }
    );
  };

  const seedSamples = async () => {
    const samples = [
      {
        name: 'Leg Day - Hypertrophy',
        category: 'Hypertrophy',
        description: 'High volume leg session focused on quad and glute growth.',
        exercises: [
          { name: 'Barbell Back Squat', youtubeLink: 'https://www.youtube.com/watch?v=ultWZbUMPL8', sets: 4, reps: '8-10', weight: '70%', rest: '120s', coachNote: 'Focus on depth and control.' },
          { name: 'Leg Press', youtubeLink: 'https://www.youtube.com/watch?v=IZxyjW7MPJQ', sets: 3, reps: '12-15', weight: 'Moderate', rest: '90s', coachNote: 'Keep feet shoulder width apart.' },
          { name: 'Leg Extensions', youtubeLink: 'https://www.youtube.com/watch?v=YyvSfVLYd8Y', sets: 3, reps: '15', weight: 'Light', rest: '60s', coachNote: 'Squeeze at the top.' },
          { name: 'Seated Leg Curl', youtubeLink: 'https://www.youtube.com/watch?v=F488k67BTNo', sets: 3, reps: '12-15', weight: 'Moderate', rest: '60s', coachNote: 'Slow eccentric phase.' }
        ]
      },
      {
        name: 'Push Day - Strength',
        category: 'Strength',
        description: 'Heavy compound movements for chest, shoulders, and triceps.',
        exercises: [
          { name: 'Bench Press', youtubeLink: 'https://www.youtube.com/watch?v=rT7DgCr-3ps', sets: 5, reps: '5', weight: '80-85%', rest: '180s', coachNote: 'Explosive on the way up.' },
          { name: 'Overhead Press', youtubeLink: 'https://www.youtube.com/watch?v=2yjwxtZ4f_4', sets: 3, reps: '8', weight: '70%', rest: '120s', coachNote: 'Core tight, no leg drive.' },
          { name: 'Dumbbell Lateral Raise', youtubeLink: 'https://www.youtube.com/watch?v=3VcKaXpzqRo', sets: 3, reps: '12-15', weight: 'Light', rest: '60s', coachNote: 'Lead with elbows.' },
          { name: 'Tricep Pushdown', youtubeLink: 'https://www.youtube.com/watch?v=2-LAMcpzHLU', sets: 3, reps: '12', weight: 'Moderate', rest: '60s', coachNote: 'Full extension.' }
        ]
      },
      {
        name: 'Pull Day - Back & Bi',
        category: 'Hypertrophy',
        description: 'Focus on back width and thickness with direct bicep work.',
        exercises: [
          { name: 'Lat Pulldown', youtubeLink: 'https://www.youtube.com/watch?v=CAwf7n6Luuc', sets: 4, reps: '10-12', weight: 'Moderate', rest: '90s', coachNote: 'Pull to upper chest.' },
          { name: 'Seated Cable Row', youtubeLink: 'https://www.youtube.com/watch?v=GZbfZ033f74', sets: 3, reps: '12', weight: 'Moderate', rest: '90s', coachNote: 'Squeeze shoulder blades.' },
          { name: 'Face Pulls', youtubeLink: 'https://www.youtube.com/watch?v=rep-qVOkqgk', sets: 3, reps: '15', weight: 'Light', rest: '60s', coachNote: 'Pull towards forehead.' },
          { name: 'Barbell Bicep Curl', youtubeLink: 'https://www.youtube.com/watch?v=kwG2ipFRgfo', sets: 3, reps: '10-12', weight: 'Moderate', rest: '60s', coachNote: 'No swinging.' }
        ]
      },
      {
        name: 'Full Body HIIT',
        category: 'HIIT',
        description: 'High intensity circuit for fat loss and conditioning.',
        exercises: [
          { name: 'Burpees', youtubeLink: 'https://www.youtube.com/watch?v=dZfeV_pLpQA', sets: 4, reps: '45s', weight: 'Bodyweight', rest: '15s', coachNote: 'Max effort.' },
          { name: 'Mountain Climbers', youtubeLink: 'https://www.youtube.com/watch?v=zT-9L37Mz1U', sets: 4, reps: '45s', weight: 'Bodyweight', rest: '15s', coachNote: 'Keep hips low.' },
          { name: 'Kettlebell Swings', youtubeLink: 'https://www.youtube.com/watch?v=sSESeQAtRdw', sets: 4, reps: '45s', weight: '16-24kg', rest: '15s', coachNote: 'Snap the hips.' },
          { name: 'Plank', youtubeLink: 'https://www.youtube.com/watch?v=pSHjTRCQxIw', sets: 4, reps: '45s', weight: 'Bodyweight', rest: '15s', coachNote: 'Core engaged.' }
        ]
      },
      {
        name: 'Shoulder Mobility',
        category: 'Mobility',
        description: 'Routine to improve shoulder health and range of motion.',
        exercises: [
          { name: 'Shoulder Dislocations (PVC Pipe)', youtubeLink: 'https://www.youtube.com/watch?v=v_Yh62S8O3k', sets: 2, reps: '15', weight: 'N/A', rest: '30s', coachNote: 'Keep arms straight.' },
          { name: 'Scapular Pull-ups', youtubeLink: 'https://www.youtube.com/watch?v=p_9S8F2_X_s', sets: 3, reps: '10', weight: 'Bodyweight', rest: '60s', coachNote: 'Only move the shoulder blades.' },
          { name: 'External Rotations', youtubeLink: 'https://www.youtube.com/watch?v=P6MMD5L7uLw', sets: 3, reps: '12', weight: 'Light Band', rest: '45s', coachNote: 'Keep elbow tucked.' }
        ]
      },
      {
        name: 'Core Crusher',
        category: 'Strength',
        description: 'Direct abdominal and core stability work.',
        exercises: [
          { name: 'Hanging Leg Raises', youtubeLink: 'https://www.youtube.com/watch?v=hdng3nmjpW8', sets: 3, reps: '10-12', weight: 'Bodyweight', rest: '60s', coachNote: 'No swinging.' },
          { name: 'Russian Twists', youtubeLink: 'https://www.youtube.com/watch?v=wkD8rjkodUI', sets: 3, reps: '20 each side', weight: '5-10kg', rest: '45s', coachNote: 'Touch the floor.' },
          { name: 'Ab Wheel Rollouts', youtubeLink: 'https://www.youtube.com/watch?v=rqiQtEW_qI0', sets: 3, reps: '10', weight: 'Bodyweight', rest: '60s', coachNote: 'Don\'t arch back.' }
        ]
      }
    ];

    setSaving(true);
    try {
      const added: WorkoutTemplate[] = [];
      for (const sample of samples) {
        const ref = await addDoc(collection(db, 'templates'), {
          ...sample,
          createdAt: serverTimestamp(),
          type: 'workout'
        });
        added.push({ ...sample, id: ref.id } as WorkoutTemplate);
      }
      setTemplates(prev => [...added, ...prev]);
      invalidateCache(CACHE_KEYS.TEMPLATES);
      showToast('Sample templates added!');
    } catch (error) {
      console.error('Error seeding templates:', error);
    } finally {
      setSaving(false);
    }
  };

  const filteredTemplates = filterCategory === 'All' 
    ? templates 
    : templates.filter(t => t.category === filterCategory);

  return (
    <div className="bg-zinc-950 border border-white/5 rounded-[40px] overflow-hidden flex flex-col h-[90vh] max-h-[1000px]">
      {/* Top Bar */}
      <div className="p-4 md:p-6 border-b border-white/5 bg-zinc-900 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-4 w-full md:w-auto">
          <div className="p-2.5 bg-orange-500 rounded-xl">
            <Calendar className="w-5 h-5 text-white" />
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Protocol Builder</span>
              <div className="w-1 h-1 rounded-full bg-zinc-700" />
              <span className="text-[10px] font-black uppercase tracking-widest text-orange-500 italic">Phase: Planning</span>
            </div>
            <h3 className="text-lg font-black uppercase italic tracking-tighter text-white flex items-center gap-2">
              Regular Workout: {initialWorkout ? `Week ${week} Day ${day}` : "New Entry"}
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full md:w-auto overflow-x-auto no-scrollbar pb-1 md:pb-0">
          <div className="flex items-center gap-2 bg-zinc-950 p-1.5 rounded-2xl border border-white/5 shrink-0">
            <div className="flex items-center gap-1.5 px-2">
              <span className="text-[10px] text-zinc-600 uppercase font-bold">Wk</span>
              <input 
                type="number" 
                value={week} 
                onChange={(e) => setWeek(parseInt(e.target.value))}
                className="w-10 bg-transparent text-sm font-black text-white text-center outline-none"
              />
            </div>
            <div className="w-[1px] h-4 bg-white/5" />
            <div className="flex items-center gap-1.5 px-2">
              <span className="text-[10px] text-zinc-600 uppercase font-bold">Day</span>
              <input 
                type="number" 
                value={day} 
                onChange={(e) => setDay(parseInt(e.target.value))}
                className="w-10 bg-transparent text-sm font-black text-white text-center outline-none"
              />
            </div>
            <div className="w-[1px] h-4 bg-white/5" />
            <input 
              type="date" 
              value={scheduledDate} 
              onChange={(e) => setScheduledDate(e.target.value)}
              className="bg-transparent text-[10px] font-black uppercase outline-none text-zinc-400 px-2"
            />
            {scheduledDate && (
              <>
                <div className="w-[1px] h-4 bg-white/5" />
                <div className="flex items-center gap-1.5 px-2">
                  <span className="text-[10px] text-zinc-600 uppercase font-bold">Time</span>
                  <input 
                    type="time" 
                    value={startTime} 
                    onChange={(e) => setStartTime(e.target.value)}
                    className="bg-transparent text-xs font-black text-white outline-none w-[70px]"
                  />
                </div>
                <div className="w-[1px] h-4 bg-white/5" />
                <div className="flex items-center gap-1.5 px-2">
                  <span className="text-[10px] text-zinc-600 uppercase font-bold">Mins</span>
                  <input 
                    type="number" 
                    value={durationMinutes} 
                    onChange={(e) => setDurationMinutes(parseInt(e.target.value) || 0)}
                    className="w-12 bg-transparent text-xs font-black text-white text-center outline-none"
                    min="1"
                  />
                </div>
              </>
            )}
          </div>

          {scheduledDate && (
            <div className="flex items-center gap-2 bg-zinc-950 p-1.5 rounded-2xl border border-white/5 px-4 shrink-0 shadow-inner">
              <label className="flex items-center gap-2 select-none cursor-pointer">
                <input 
                  type="checkbox" 
                  checked={syncToCalendar} 
                  onChange={(e) => setSyncToCalendar(e.target.checked)}
                  className="w-4 h-4 rounded border-white/10 bg-zinc-900 text-orange-500 focus:ring-0 outline-none cursor-pointer"
                />
                <span className="text-[9px] font-black uppercase tracking-wider text-zinc-400">
                  Sync to Calendar
                </span>
              </label>
              <div className="w-[1px] h-3 bg-zinc-800" />
              <span className={cn(
                "inline-block w-1.5 h-1.5 rounded-full",
                client?.googleCalTokens?.access_token ? "bg-green-500 animate-pulse" : "bg-zinc-600"
              )} title={client?.googleCalTokens?.access_token ? "Google Calendar Connected" : "No Google Calendar connected"} />
            </div>
          )}

          <button 
            onClick={() => setShowTemplateModal(true)}
            className="p-3 bg-zinc-950 border border-white/5 rounded-2xl hover:text-orange-500 transition-all shrink-0"
            title="Workout Vault"
          >
            <Layout className="w-5 h-5" />
          </button>

          <button 
            onClick={() => {
              setActiveVaultTab('archive');
              setShowTemplateModal(true);
            }}
            className="p-3 bg-zinc-950 border border-white/5 rounded-2xl hover:text-orange-500 hover:border-orange-500/30 transition-all shrink-0 flex items-center gap-2 px-4"
            title="Save draft layout as custom template protocol in Vault"
          >
            <Save className="w-4 h-4 text-orange-500" />
            <span className="hidden sm:inline text-[9px] font-black uppercase tracking-widest text-zinc-300">Save Template</span>
          </button>

          <button 
            onClick={downloadActiveAsWordDoc}
            className="p-3 bg-zinc-950 border border-white/5 rounded-2xl hover:text-orange-500 hover:border-orange-500/30 transition-all shrink-0 flex items-center gap-2 px-4"
            title="Download active protocol as Microsoft Word document"
          >
            <Download className="w-4 h-4 text-orange-500" />
            <span className="hidden sm:inline text-[9px] font-black uppercase tracking-widest text-zinc-300">Download DOC</span>
          </button>

          {initialWorkout && (
            <button 
              onClick={() => setShowDuplicateModal(true)}
              className="p-3 bg-zinc-950 border border-white/5 rounded-2xl hover:text-blue-500 transition-all shrink-0"
              title="Duplicate Protocol"
            >
              <Copy className="w-5 h-5" />
            </button>
          )}

          <button
            onClick={handleSaveWorkout}
            disabled={saving}
            className="flex-1 md:flex-none px-8 py-3 bg-orange-500 hover:bg-orange-600 text-white font-black uppercase text-xs tracking-widest rounded-2xl transition-all shadow-xl shadow-orange-500/20 flex items-center justify-center gap-3 shrink-0"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save</span>
          </button>
        </div>
      </div>

      {/* Main Split Layout */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden bg-zinc-950">
        {/* Left: Planning Dashboard */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-0 md:p-1">
          <div className="p-6 md:p-8 space-y-10">
            {/* Instructions */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 flex items-center gap-2">
                  <FileSearch className="w-3 h-3 text-orange-500" />
                  Global Instructions
                </h4>
              </div>
              <textarea
                value={workoutNotes}
                onChange={(e) => setWorkoutNotes(e.target.value)}
                placeholder="Add general instructions for this session... (e.g., target RPE, warm-up protocol, etc.)"
                className="w-full bg-zinc-900/50 border border-white/5 rounded-[24px] p-6 text-sm text-zinc-300 outline-none focus:border-orange-500/30 min-h-[120px] transition-all resize-none italic"
              />
            </div>

            {/* Exercises Table-style Container */}
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 flex items-center gap-2">
                  <Dumbbell className="w-3 h-3 text-orange-500" />
                  Exercise Pipeline
                </h4>
                <div className="flex items-center gap-1.5 p-1 bg-zinc-900 rounded-xl border border-white/5">
                  <button className="px-3 py-1.5 text-[8px] font-black uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Superset</button>
                  <button className="px-3 py-1.5 text-[8px] font-black uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Circuit</button>
                  <button 
                    onClick={handleAutoLinkVaultExercises}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/10 text-emerald-400 text-[8px] font-black uppercase tracking-widest rounded-lg border border-emerald-500/20 hover:bg-emerald-500/20 hover:border-emerald-500/40 transition-all"
                    title="Automatically check Vault for demo video links and coaching cues"
                  >
                    <Wand2 className="w-3 h-3" />
                    Auto-Link Vault
                  </button>
                  <button 
                    onClick={() => setShowAddExerciseFromVaultModal(true)}
                    className="flex items-center gap-2 px-3 py-1.5 bg-orange-500/10 text-orange-500 text-[8px] font-black uppercase tracking-widest rounded-lg border border-orange-500/10 hover:bg-orange-500/20 hover:border-orange-500/30 transition-all"
                  >
                    <Copy className="w-3 h-3" />
                    Copy from Vault
                  </button>
                  <button onClick={addExercise} className="flex items-center gap-2 px-4 py-1.5 bg-zinc-950 text-[8px] font-black uppercase tracking-widest text-white rounded-lg border border-white/5 hover:border-orange-500/30 transition-all">
                    <Plus className="w-3 h-3" />
                    Drop Exercise
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                {exercises.map((ex, idx) => (
                  <motion.div 
                    layout
                    key={idx}
                    className={cn(
                      "group bg-zinc-900/30 rounded-3xl border transition-all overflow-hidden",
                      expandedIndex === idx ? "border-orange-500/20 bg-zinc-900/50" : "border-white/5 hover:border-white/10"
                    )}
                  >
                    <div 
                      onClick={() => setExpandedIndex(expandedIndex === idx ? null : idx)}
                      className="flex items-center gap-4 p-5 cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-xl bg-zinc-950 border border-white/5 flex items-center justify-center text-[10px] font-black text-zinc-500 shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </div>
                      
                      <div className="flex-1 min-w-0" onClick={(e) => e.stopPropagation()}>
                        <ExerciseAutocompleteInput
                          value={ex.name}
                          onChange={(name) => updateExercise(idx, 'name', name)}
                          onSelectVaultItem={(vaultItem) => {
                            const updated = {
                              ...ex,
                              name: vaultItem.name,
                              youtubeLink: vaultItem.youtubeLink || ex.youtubeLink || '',
                              sets: vaultItem.sets || ex.sets || 3,
                              reps: vaultItem.reps || ex.reps || '12',
                              weight: vaultItem.weight || ex.weight || '',
                              rest: vaultItem.rest || ex.rest || '60s',
                              coachNote: vaultItem.coachNote || ex.coachNote || '',
                              block: vaultItem.block || ex.block || 'Conditioning'
                            };
                            const newExs = [...exercises];
                            newExs[idx] = updated;
                            setExercises(newExs);
                            if (isDirectVideoLink(vaultItem.youtubeLink)) {
                              showToast(`Loaded "${vaultItem.name}" with demo video from Library!`, 'success');
                            }
                          }}
                          vaultExercises={allVaultExercises}
                          hasVideoLink={isDirectVideoLink(ex.youtubeLink)}
                          placeholder="Select or type exercise name..."
                        />
                      </div>

                      <div className="hidden lg:flex items-center gap-6 px-4">
                        <div className="flex flex-col items-center">
                          <span className="text-[8px] font-black text-zinc-600 uppercase mb-1">Sets</span>
                          <span className="text-xs font-black text-orange-500">{ex.sets}</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <span className="text-[8px] font-black text-zinc-600 uppercase mb-1">Target</span>
                          <span className="text-xs font-black text-white">{ex.reps}</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <span className="text-[8px] font-black text-zinc-600 uppercase mb-1">Weight</span>
                          <span className="text-xs font-black text-white">{ex.weight || '-'}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 border-l border-white/5 pl-4 ml-2">
                        <button
                          onClick={(e) => { e.stopPropagation(); moveExercise(idx, 'up'); }}
                          disabled={idx === 0}
                          className="p-1.5 bg-zinc-950 rounded-lg text-zinc-600 hover:text-orange-500 disabled:opacity-20 transition-all border border-white/5"
                        >
                          <ChevronUp className="w-4 h-4" />
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); removeExercise(idx); }}
                          className="p-1.5 bg-zinc-950 rounded-lg text-zinc-600 hover:text-red-500 transition-all border border-white/5"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <AnimatePresence>
                      {expandedIndex === idx && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          className="px-5 pb-5 pt-0 border-t border-white/5"
                        >
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-5">
                            <div className="space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Sets</label>
                              <input
                                type="number"
                                value={ex.sets}
                                onChange={(e) => updateExercise(idx, 'sets', parseInt(e.target.value))}
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-xs font-bold text-white outline-none focus:border-orange-500/30 transition-all"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Target / Reps</label>
                              <input
                                value={ex.reps}
                                onChange={(e) => updateExercise(idx, 'reps', e.target.value)}
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-xs font-bold text-white outline-none focus:border-orange-500/30 transition-all"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Load / Weight</label>
                              <input
                                value={ex.weight}
                                onChange={(e) => updateExercise(idx, 'weight', e.target.value)}
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-xs font-bold text-white outline-none focus:border-orange-500/30 transition-all"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Rest Period</label>
                              <input
                                value={ex.rest}
                                onChange={(e) => updateExercise(idx, 'rest', e.target.value)}
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-xs font-bold text-white outline-none focus:border-orange-500/30 transition-all"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Session Block</label>
                              <select
                                value={ex.block || 'Conditioning'}
                                onChange={(e) => updateExercise(idx, 'block', e.target.value)}
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-xs font-bold text-white outline-none focus:border-orange-500/30 transition-all appearance-none cursor-pointer"
                              >
                                <option value="Warm-Up">Warm-Up</option>
                                <option value="Conditioning">Conditioning</option>
                                <option value="Cool Down">Cool Down</option>
                                <option value="Main Session">Main Session</option>
                              </select>
                            </div>
                          </div>

                          <div className="mt-4 flex flex-col md:flex-row gap-4">
                            <div className="flex-1 space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1 flex items-center justify-between">
                                Internal Demo Link
                                {ex.youtubeLink && <CheckCircle className="w-3 h-3 text-green-500" />}
                              </label>
                              <div className="flex gap-2">
                                <input
                                  value={ex.youtubeLink}
                                  onChange={(e) => updateExercise(idx, 'youtubeLink', e.target.value)}
                                  placeholder="Demo URL (YouTube, Vimeo, Shorts...)"
                                  className="flex-1 bg-zinc-950 border border-white/5 rounded-xl px-4 py-3 text-[10px] font-mono text-zinc-400 outline-none focus:border-orange-500/30 transition-all"
                                />
                                <button
                                  onClick={() => openVideoSearchModal({
                                    exerciseName: ex.name,
                                    currentUrl: ex.youtubeLink || '',
                                    onSelect: (url) => updateExercise(idx, 'youtubeLink', url)
                                  })}
                                  disabled={!ex.name}
                                  className="p-3 bg-zinc-950 border border-white/5 rounded-xl hover:text-orange-500 hover:border-orange-500/30 transition-all disabled:opacity-20"
                                  title="Search relevant exercise videos on YouTube"
                                >
                                  <Search className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                            <div className="flex-1 space-y-1.5">
                              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-widest pl-1">Cues / Notes</label>
                              <textarea
                                value={ex.coachNote}
                                onChange={(e) => updateExercise(idx, 'coachNote', e.target.value)}
                                placeholder="Specific cues for technical precision..."
                                className="w-full bg-zinc-950 border border-white/5 rounded-xl px-4 py-2.5 text-xs font-medium text-zinc-400 outline-none focus:border-orange-500/30 transition-all h-[46px] resize-none"
                              />
                            </div>
                          </div>

                          {/* Voice Instruction Recording/Playback */}
                          <div className="mt-4">
                            <VoiceNoteRecorder
                              voiceNote={ex.voiceNote}
                              onSave={(base64) => updateExercise(idx, 'voiceNote', base64)}
                            />
                          </div>

                          {ex.youtubeLink && getYouTubeId(ex.youtubeLink) && (
                            <div 
                              onClick={() => setActiveVideo({ url: ex.youtubeLink!, title: ex.name })}
                              className="mt-4 relative aspect-video rounded-2xl overflow-hidden border border-white/5 bg-zinc-950 group/preview cursor-pointer"
                            >
                              <img 
                                src={`https://img.youtube.com/vi/${getYouTubeId(ex.youtubeLink)}/maxresdefault.jpg`}
                                alt="Demo Preview"
                                className="w-full h-full object-cover opacity-40 group-hover/preview:opacity-60 transition-opacity"
                                onError={(e) => {
                                  // Fallback if maxres is not available
                                  const target = e.target as HTMLImageElement;
                                  if (!target.src.includes('mqdefault')) {
                                    target.src = `https://img.youtube.com/vi/${getYouTubeId(ex.youtubeLink)}/mqdefault.jpg`;
                                  }
                                }}
                              />
                              <div className="absolute inset-0 flex items-center justify-center">
                                <div className="p-4 bg-black/60 backdrop-blur-md rounded-full border border-white/20 transform group-hover/preview:scale-110 transition-transform">
                                  <Play className="w-6 h-6 text-orange-500 fill-current" />
                                </div>
                              </div>
                              <div className="absolute top-4 right-4 flex gap-2 opacity-0 group-hover/preview:opacity-100 transition-opacity">
                                <a href={ex.youtubeLink} target="_blank" rel="noopener noreferrer" className="p-2.5 bg-black/80 rounded-xl text-white hover:text-orange-500 border border-white/10">
                                  <ExternalLink className="w-4 h-4" />
                                </a>
                                <button 
                                  onClick={() => updateExercise(idx, 'youtubeLink', '')}
                                  className="p-2.5 bg-black/80 rounded-xl text-white hover:text-red-500 border border-white/10"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                ))}
              </div>

              {exercises.length === 0 && (
                <div className="p-20 border border-dashed border-white/5 rounded-[40px] flex flex-col items-center justify-center text-center space-y-4">
                  <div className="p-6 bg-zinc-900 rounded-full border border-white/5">
                    <Activity className="w-12 h-12 text-zinc-800" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-black text-white uppercase italic tracking-tighter">Empty Pipeline</p>
                    <p className="text-xs text-zinc-500 font-medium">Search the high-performance catalog on the right to start building.</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: YouTube Hub */}
        <div className="hidden bg-zinc-900/50 flex flex-col border-l border-white/5">
          <div className="p-6 md:p-8 space-y-6 flex flex-col h-full">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-orange-500">Demo Library</h4>
                  <p className="text-[18px] font-black uppercase italic tracking-tighter text-white">Cloud Search Engine</p>
                </div>
                <div className="p-2.5 bg-zinc-950 rounded-xl border border-white/5">
                  <Youtube className="w-5 h-5 text-red-500" />
                </div>
              </div>

              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-6 flex items-center pointer-events-none transition-colors group-focus-within:text-orange-500">
                  <Search className="w-5 h-5 text-zinc-600" />
                </div>
                <input 
                  type="text" 
                  value={globalSearchQuery}
                  onChange={(e) => setGlobalSearchQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSearchVideos(globalSearchQuery)}
                  placeholder="Scan YouTube for elite demonstrations..." 
                  className="w-full bg-zinc-950 border border-white/5 rounded-[24px] pl-16 pr-24 py-5 text-sm text-zinc-300 outline-none focus:border-orange-500/50 shadow-2xl transition-all"
                />
                <div className="absolute inset-y-0 right-4 flex items-center gap-2">
                  {globalSearchQuery && (
                    <button 
                      onClick={() => { setGlobalSearchQuery(''); setGlobalSearchResults([]); }}
                      className="p-2 text-zinc-500 hover:text-white"
                    >
                      <Plus className="w-5 h-5 rotate-45" />
                    </button>
                  )}
                  <button 
                    onClick={() => handleSearchVideos(globalSearchQuery)}
                    disabled={!globalSearchQuery || isGlobalSearching}
                    className="p-3 bg-orange-500 text-white rounded-xl shadow-lg shadow-orange-500/20 hover:bg-orange-600 transition-all disabled:opacity-50"
                  >
                    {isGlobalSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar -mx-2 px-2">
              <AnimatePresence mode="wait">
                {isGlobalSearching ? (
                  <motion.div 
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="h-full flex flex-col items-center justify-center py-20"
                  >
                    <div className="w-16 h-16 border-4 border-orange-500/10 border-t-orange-500 rounded-full animate-spin mb-6" />
                    <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 animate-pulse">Scanning Cloud Archives...</p>
                  </motion.div>
                ) : globalSearchResults.length > 0 ? (
                  <motion.div 
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 gap-4 pb-10"
                  >
                    {globalSearchResults.map((video, vIdx) => {
                      const ytId = getYouTubeId(video.url);
                      return (
                        <motion.div
                          key={vIdx}
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ delay: vIdx * 0.05 }}
                          onClick={() => setActiveVideo({ url: video.url, title: video.title })}
                          className="group/video bg-zinc-950 border border-white/5 rounded-[28px] overflow-hidden hover:border-orange-500/30 transition-all flex flex-col shadow-xl cursor-pointer"
                        >
                          <div className="relative aspect-video overflow-hidden border-b border-white/5">
                            <img 
                              src={ytId ? `https://img.youtube.com/vi/${ytId}/mqdefault.jpg` : "https://images.unsplash.com/photo-1517836357463-d25dfeac3438?w=800&auto=format&fit=crop&q=60"} 
                              className="w-full h-full object-cover opacity-60 group-hover/video:opacity-80 transition-opacity"
                              referrerPolicy="no-referrer"
                            />
                            <div className="absolute inset-0 bg-black/20" />
                            <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover/video:opacity-100 transition-opacity pointer-events-none">
                              <Play className="w-10 h-10 text-white fill-current drop-shadow-2xl" />
                            </div>
                            <button 
                              onClick={() => handleAddFromSearch(video)}
                              className="absolute top-4 right-4 p-3 bg-orange-500 text-white rounded-2xl shadow-xl transform scale-0 group-hover/video:scale-100 transition-all hover:bg-orange-600 active:scale-95"
                              title="Add to Protocol"
                            >
                              <Plus className="w-5 h-5 font-bold" />
                            </button>
                          </div>
                          <div className="p-5 flex-1 flex flex-col justify-between space-y-3">
                            <h5 className="text-[11px] font-black uppercase italic tracking-tighter text-zinc-300 leading-tight group-hover/video:text-white transition-colors line-clamp-2">
                              {video.title}
                            </h5>
                            <div className="flex items-center justify-between">
                              <span className="text-[8px] font-black text-zinc-600 uppercase tracking-widest flex items-center gap-1">
                                <Search className="w-3 h-3" />
                                Certified Demo
                              </span>
                              <a 
                                href={video.url} 
                                target="_blank" 
                                rel="noopener noreferrer"
                                className="text-[8px] font-black text-orange-500 uppercase tracking-widest hover:underline"
                              >
                                Preview Original
                              </a>
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </motion.div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center py-20 text-center px-10">
                    <div className="w-20 h-20 rounded-full bg-zinc-950 border border-white/5 flex items-center justify-center mb-6">
                      <Search className="w-8 h-8 text-zinc-800" />
                    </div>
                    <p className="text-xs font-black uppercase text-zinc-500 tracking-widest mb-2">Search The Vault</p>
                    <p className="text-[10px] text-zinc-700 font-medium leading-relaxed">
                      Enter any exercise name above to pull high-quality demonstration videos directly from our curated YouTube cloud intelligence.
                    </p>
                  </div>
                )}
              </AnimatePresence>
            </div>

            {/* Hub Footer */}
            <div className="pt-6 border-t border-white/5 text-center">
              <div className="flex items-center justify-center gap-2 mb-2 text-red-500 group cursor-help" title="Suggestions are powered by Gemini Cloud Search">
                <Youtube className="w-4 h-4" />
                <span className="text-[9px] font-black uppercase tracking-[0.2em]">Suggestions via AI Cloud Engine</span>
              </div>
              <p className="text-[8px] text-zinc-600 font-medium uppercase tracking-widest">
                Import from our YouTube suggestions
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Template Modal */}
      <AnimatePresence>
        {showTemplateModal && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowTemplateModal(false)}
              className="absolute inset-0 bg-black/95 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-4xl bg-zinc-900 border border-white/10 rounded-[48px] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
            >
              <div className="p-8 border-b border-white/5 flex items-center justify-between">
                <div>
                  <h3 className="font-black text-2xl uppercase italic tracking-tighter text-white">Elite Protocol Vault</h3>
                  <p className="text-orange-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">Access curated training strategies & smart utilities</p>
                </div>
                <button onClick={() => setShowTemplateModal(false)} className="p-3 bg-zinc-950 rounded-2xl text-zinc-500 hover:text-white transition-all">
                  <X className="w-7 h-7" />
                </button>
              </div>

              {/* Secure Vault Tabs Bar */}
              <div className="flex border-b border-white/5 px-8 bg-zinc-950/40 divide-x divide-white/5">
                <button
                  onClick={() => setActiveVaultTab('vault')}
                  className={`px-6 py-4 text-[10px] font-black uppercase tracking-[0.15em] transition-all flex items-center gap-2 ${
                    activeVaultTab === 'vault' ? 'text-orange-500 bg-zinc-900/30' : 'text-zinc-550 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <LayoutDashboard className="w-3.5 h-3.5 text-zinc-500" />
                  Stored Protocols
                </button>
                <button
                  onClick={() => setActiveVaultTab('archive')}
                  className={`px-6 py-4 text-[10px] font-black uppercase tracking-[0.15em] transition-all flex items-center gap-2 ${
                    activeVaultTab === 'archive' ? 'text-orange-500 bg-zinc-900/30' : 'text-zinc-550 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <Save className="w-3.5 h-3.5 text-zinc-500" />
                  Archive Current
                </button>
                <button
                  onClick={() => {
                    setActiveVaultTab('sheets');
                    setImportStep('url');
                    setParsedProgram(null);
                  }}
                  className={`px-6 py-4 text-[10px] font-black uppercase tracking-[0.15em] transition-all flex items-center gap-2 ${
                    activeVaultTab === 'sheets' ? 'text-orange-500 bg-zinc-900/30 font-black' : 'text-zinc-550 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 text-orange-500" />
                  Import Google Sheet Plan
                </button>
              </div>

              <div className="p-8 space-y-10 overflow-y-auto custom-scrollbar flex-1">
                {activeVaultTab === 'archive' && (
                  /* Save New Template */
                  <div className="bg-zinc-950/50 p-8 rounded-[40px] border border-white/5 space-y-6">
                    <div className="flex items-center gap-3">
                      <Save className="w-4 h-4 text-orange-500" />
                      <h4 className="text-xs font-black text-zinc-500 uppercase tracking-[0.2em]">Archive Current Strategy</h4>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <label className="text-[10px] text-zinc-600 uppercase font-bold pl-1">Protocol Title</label>
                        <input
                          value={templateName}
                          onChange={(e) => setTemplateName(e.target.value)}
                          placeholder="e.g. Hypertrophy A: Legs"
                          className="w-full bg-zinc-900 border border-white/5 rounded-2xl px-5 py-4 text-sm font-bold text-white outline-none focus:border-orange-500/30 transition-all"
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[10px] text-zinc-600 uppercase font-bold pl-1">System Category</label>
                        <select
                          value={templateCategory}
                          onChange={(e) => setTemplateCategory(e.target.value)}
                          className="w-full bg-zinc-900 border border-white/5 rounded-2xl px-5 py-4 text-sm font-bold text-white outline-none focus:border-orange-500/30 transition-all appearance-none"
                        >
                          {categories.filter(c => c !== 'All').map(c => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] text-zinc-600 uppercase font-bold pl-1">Architecture Summary</label>
                      <textarea
                        value={templateDescription}
                        onChange={(e) => setTemplateDescription(e.target.value)}
                        placeholder="Briefly describe the intent behind this protocol..."
                        className="w-full bg-zinc-900 border border-white/5 rounded-2xl px-5 py-4 text-sm font-medium text-zinc-400 outline-none focus:border-orange-500/30 transition-all min-h-[80px] resize-none"
                      />
                    </div>
                    <button
                      onClick={handleSaveTemplate}
                      disabled={!templateName.trim() || saving}
                      className="w-full bg-orange-500 text-white font-black py-4 rounded-2xl hover:bg-orange-600 disabled:opacity-50 transition-all flex items-center justify-center gap-3 shadow-xl shadow-orange-500/20"
                    >
                      {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
                      <span className="uppercase text-xs tracking-widest">Commit to Vault</span>
                    </button>
                  </div>
                )}

                {activeVaultTab === 'vault' && (
                  <div className="space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-2">
                      <div className="flex items-center gap-3">
                        <LayoutDashboard className="w-4 h-4 text-orange-500" />
                        <h4 className="text-xs font-black text-zinc-500 uppercase tracking-[0.2em]">Stored Protocols</h4>
                      </div>
                      <div className="flex items-center gap-3 bg-zinc-950 p-1.5 rounded-xl border border-white/5">
                        <span className="text-[10px] text-zinc-600 uppercase font-black px-2 tracking-widest">Filter by:</span>
                        <select
                          value={filterCategory}
                          onChange={(e) => setFilterCategory(e.target.value)}
                          className="bg-transparent text-[10px] font-black uppercase text-zinc-400 outline-none pr-4 font-mono select-none"
                        >
                          {categories.map(c => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Source Tab Selector */}
                    <div className="flex flex-wrap gap-2 p-1 bg-zinc-950 border border-white/5 rounded-2xl w-fit">
                      <button
                        onClick={() => setVaultWorkoutTab('custom')}
                        className={cn(
                          "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                          vaultWorkoutTab === 'custom' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        My Workouts
                      </button>
                      <button
                        onClick={() => setVaultWorkoutTab('curated')}
                        className={cn(
                          "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                          vaultWorkoutTab === 'curated' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Curated Classics
                      </button>
                      <button
                        onClick={() => setVaultWorkoutTab('programs')}
                        className={cn(
                          "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                          vaultWorkoutTab === 'programs' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                        )}
                      >
                        Programs & Splits
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-12">
                      {/* Custom Single Workouts from Vault */}
                      {vaultWorkoutTab === 'custom' && filteredTemplates.map((t) => (
                        <div key={t.id} className="flex flex-col p-6 bg-zinc-950 border border-white/5 rounded-[40px] group hover:border-orange-500/30 transition-all gap-4">
                          <div className="flex items-start justify-between">
                            <div className="flex-1">
                              <span className="px-2.5 py-1 bg-orange-500/10 text-orange-500 text-[8px] font-black rounded-lg uppercase tracking-widest mb-3 inline-block">
                                {t.category || 'General'}
                              </span>
                              <h5 className="font-black text-lg text-white uppercase italic tracking-tighter leading-tight">{t.name}</h5>
                              {t.description && (
                                <p className="text-xs text-zinc-600 mt-2 font-medium line-clamp-2 italic">"{t.description}"</p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 mt-2 pt-4 border-t border-white/5">
                            <button
                              onClick={() => {
                                importTemplate(t);
                                setShowTemplateModal(false);
                              }}
                              className="flex-1 px-4 py-3 bg-white/5 rounded-2xl text-zinc-400 hover:text-white hover:bg-white/10 transition-all text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2"
                            >
                              <Download className="w-3 h-3" />
                              Deploy Workout
                            </button>
                            <button
                              onClick={() => duplicateTemplate(t)}
                              className="p-3 bg-white/5 rounded-2xl text-zinc-400 hover:text-blue-500 hover:bg-white/10 transition-all border border-transparent"
                              title="Duplicate"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                            <button
                              onClick={() => deleteTemplate(t.id!)}
                              className="p-3 bg-white/5 rounded-2xl text-zinc-400 hover:text-red-500 hover:bg-white/10 transition-all border border-transparent"
                              title="Expunge"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                          
                          <div className="flex items-center justify-between text-[8px] font-black text-zinc-700 uppercase tracking-[0.2em] px-2">
                            <span>Payload: {t.exercises?.length || 0} Units</span>
                            <span>Archived: {t.createdAt ? format(t.createdAt.toDate(), 'MMM d') : 'Recent'}</span>
                          </div>
                        </div>
                      ))}

                      {/* Curated Single Workouts from Classics */}
                      {vaultWorkoutTab === 'curated' && (() => {
                        const filteredCuratedLocal = filterCategory === 'All'
                          ? WORKOUT_TEMPLATES
                          : WORKOUT_TEMPLATES.filter(c => c.category === filterCategory);
                        return filteredCuratedLocal.map((t) => (
                          <div key={t.id || t.name} className="flex flex-col p-6 bg-zinc-950 border border-white/5 rounded-[40px] group hover:border-orange-500/30 transition-all gap-4">
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <span className="px-2.5 py-1 bg-zinc-900 text-zinc-400 text-[8px] font-black rounded-lg uppercase tracking-widest mb-3 inline-block">
                                  {t.category || 'General'}
                                </span>
                                <h5 className="font-black text-lg text-white uppercase italic tracking-tighter leading-tight">{t.name}</h5>
                                {t.description && (
                                  <p className="text-xs text-zinc-500 mt-2 font-medium line-clamp-2">"{t.description}"</p>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 mt-2 pt-4 border-t border-white/5">
                              <button
                                onClick={() => {
                                  importTemplate(t);
                                  setShowTemplateModal(false);
                                }}
                                className="flex-1 px-4 py-3 bg-orange-500/10 hover:bg-orange-500/20 text-orange-500 rounded-2xl transition-all text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2"
                              >
                                <Download className="w-3 h-3" />
                                Deploy Workout
                              </button>
                            </div>
                            
                            <div className="flex items-center justify-between text-[8px] font-black text-zinc-700 uppercase tracking-[0.2em] px-2">
                              <span>Exercises: {t.exercises?.length || 0} Units</span>
                              <span>System Classic</span>
                            </div>
                          </div>
                        ));
                      })()}

                      {/* Weekly Programs Selection */}
                      {vaultWorkoutTab === 'programs' && (() => {
                        const allProgramsCombined = [...WEEKLY_PROGRAMS, ...dbProgramTemplates];
                        const filteredCombinedPrograms = filterCategory === 'All'
                          ? allProgramsCombined
                          : allProgramsCombined.filter(p => p.category === filterCategory);
                        return filteredCombinedPrograms.map((p) => (
                          <div key={p.id || p.name} className="flex flex-col p-6 bg-zinc-950 border border-white/5 rounded-[40px] group hover:border-orange-500/30 transition-all gap-4 col-span-1 sm:col-span-2">
                            <div className="flex items-start justify-between">
                              <div className="flex-1">
                                <span className="px-2.5 py-1 bg-purple-500/10 text-purple-400 text-[8px] font-black rounded-lg uppercase tracking-widest mb-3 inline-block border border-purple-500/20">
                                  {p.category || 'Program'}
                                </span>
                                <h5 className="font-black text-lg text-white uppercase italic tracking-tighter leading-tight">{p.name}</h5>
                                {p.description && (
                                  <p className="text-xs text-zinc-500 mt-2 font-medium">{p.description}</p>
                                )}
                              </div>
                            </div>
                            
                            <div className="space-y-3 mt-2 pt-4 border-t border-white/5">
                              <span className="text-[10px] font-black uppercase text-orange-500 tracking-wider block">Choose Workout Day to Load:</span>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {p.weeks?.[0]?.days?.map((day: any, dIdx: number) => (
                                  <button
                                    key={dIdx}
                                    onClick={() => {
                                      setExercises(JSON.parse(JSON.stringify(day.exercises || [])));
                                      if (p.description || p.name) {
                                        setWorkoutNotes(`--- ${p.name} - ${day.label || 'Workout'} ---\n${p.description || ''}`);
                                      }
                                      setShowTemplateModal(false);
                                      showToast(`Loaded "${p.name} - ${day.label || 'Workout'}" (Day ${day.dayNumber}) successfully!`);
                                    }}
                                    className="text-left px-4 py-3.5 bg-zinc-900 border border-white/5 rounded-2xl hover:border-orange-500/30 hover:bg-zinc-850 text-zinc-300 transition-all text-xs font-bold flex items-center justify-between"
                                  >
                                    <div className="flex items-center gap-3">
                                      <span className="text-[10px] bg-orange-500/10 text-orange-500 px-2.5 py-1 rounded-lg font-mono font-black uppercase">
                                        Day {day.dayNumber}
                                      </span>
                                      <span className="truncate max-w-[140px] text-zinc-200">{day.label || 'Workout'}</span>
                                    </div>
                                    <div className="flex items-center gap-2 text-[10px] text-zinc-500 font-mono font-black uppercase">
                                      <span>{day.exercises?.length || 0} Exercises</span>
                                      <ChevronRight className="w-3.5 h-3.5 text-zinc-600" />
                                    </div>
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        ));
                      })()}

                      {/* Empty states handling */}
                      {vaultWorkoutTab === 'custom' && filteredTemplates.length === 0 && (
                        <div className="col-span-full py-20 text-center bg-zinc-950/50 border border-dashed border-white/5 rounded-[40px] space-y-4">
                          <Layout className="w-10 h-10 text-zinc-800 mx-auto opacity-30" />
                          <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Custom Vault is currently empty</p>
                          {templates.length === 0 && (
                            <button
                              onClick={seedSamples}
                              className="text-orange-500 text-[10px] font-black uppercase tracking-widest hover:underline"
                            >
                              Provision Sample Strategies
                            </button>
                          )}
                        </div>
                      )}
                      
                      {vaultWorkoutTab === 'curated' && (() => {
                        const filteredCuratedLocal = filterCategory === 'All'
                          ? WORKOUT_TEMPLATES
                          : WORKOUT_TEMPLATES.filter(c => c.category === filterCategory);
                        return filteredCuratedLocal.length === 0;
                      })() && (
                        <div className="col-span-full py-20 text-center bg-zinc-950/50 border border-dashed border-white/5 rounded-[40px] space-y-4">
                          <Layout className="w-10 h-10 text-zinc-800 mx-auto opacity-30" />
                          <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">No classic curated single workouts matching filter</p>
                        </div>
                      )}

                      {vaultWorkoutTab === 'programs' && (() => {
                        const allProgramsCombined = [...WEEKLY_PROGRAMS, ...dbProgramTemplates];
                        const filteredCombinedPrograms = filterCategory === 'All'
                          ? allProgramsCombined
                          : allProgramsCombined.filter(p => p.category === filterCategory);
                        return filteredCombinedPrograms.length === 0;
                      })() && (
                        <div className="col-span-full py-20 text-center bg-zinc-950/50 border border-dashed border-white/5 rounded-[40px] space-y-4">
                          <Layout className="w-10 h-10 text-zinc-800 mx-auto opacity-30" />
                          <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">No training programs matching filter</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activeVaultTab === 'sheets' && (
                  <div className="space-y-8">
                    {/* Header */}
                    <div className="bg-gradient-to-r from-orange-500/10 via-zinc-950 to-zinc-950 p-8 rounded-[40px] border border-white/5 flex flex-col md:flex-row md:items-center justify-between gap-6">
                      <div className="space-y-2">
                        <span className="px-2.5 py-1 bg-orange-500/10 text-orange-500 text-[8px] font-black rounded-lg uppercase tracking-widest inline-block">
                          AI-Powered Sheets Importer
                        </span>
                        <h4 className="font-black text-xl text-white uppercase italic tracking-tighter leading-tight">Sync Training Protocols From Google Sheets</h4>
                        <p className="text-xs text-zinc-500 leading-relaxed max-w-xl">
                          Paste your workout spreadsheet URL. We'll connect securely via Google Auth, retrieve individual tab contents, and utilize the Olympic coaching engine to intelligently map columns to high-fidelity exercises.
                        </p>
                      </div>
                      {googleAccessToken && (
                        <div className="flex items-center gap-2 self-start bg-green-500/10 border border-green-500/15 rounded-2xl px-4 py-3">
                          <CheckCircle className="w-4 h-4 text-green-500" />
                          <div className="text-left">
                            <span className="text-[9px] font-black uppercase tracking-wider text-green-500 block">Link Established</span>
                            <span className="text-[10px] text-zinc-400 font-bold block">Connected to Google</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Step 1: Input URL and Connect */}
                    {importStep === 'url' && (
                      <div className="bg-zinc-950/40 p-8 rounded-[40px] border border-white/5 space-y-6">
                        <div className="space-y-2">
                          <label className="text-[10px] text-zinc-500 uppercase tracking-widest font-black pl-1 block">Spreadsheet URL</label>
                          <input
                            type="text"
                            value={googleSheetUrl}
                            onChange={(e) => setGoogleSheetUrl(e.target.value)}
                            placeholder="https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit..."
                            className="w-full bg-zinc-900 border border-white/5 rounded-2xl px-5 py-4 text-sm font-medium text-white placeholder-zinc-700 outline-none focus:border-orange-500/30 transition-all"
                          />
                          <p className="text-[9px] text-zinc-600 pl-1 mt-1 font-mono">
                            Example: https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjDpKK5qgY27S9ToZZS/edit
                          </p>
                        </div>

                        <button
                          onClick={handleConnectAndLoadSheets}
                          disabled={isFetchingSheet || !googleSheetUrl.trim()}
                          className="w-full bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white font-black py-4 rounded-2xl transition-all flex items-center justify-center gap-3 shadow-xl shadow-orange-500/20"
                        >
                          {isFetchingSheet ? (
                            <Loader2 className="w-5 h-5 animate-spin" />
                          ) : (
                            <Sparkles className="w-5 h-5" />
                          )}
                          <span className="uppercase text-xs tracking-widest">
                            {googleAccessToken ? 'Read Sheet Structure' : 'Establish Google Auth & Load'}
                          </span>
                        </button>
                      </div>
                    )}

                    {/* Step 2: Select Sheet / Tab */}
                    {importStep === 'sheets_list' && (
                      <div className="bg-zinc-950/40 p-8 rounded-[40px] border border-white/5 space-y-6">
                        <div className="space-y-4">
                          <div className="flex items-center gap-2">
                            <CheckCircle className="w-4 h-4 text-green-500" />
                            <h4 className="text-[10px] text-zinc-400 uppercase tracking-widest font-black">Success! Structure Loaded</h4>
                          </div>
                          
                          <div className="space-y-2">
                            <label className="text-[10px] text-zinc-500 uppercase tracking-widest font-black pl-1 block">Choose Target Spreadsheet Tab</label>
                            <select
                              value={selectedSheetName}
                              onChange={(e) => setSelectedSheetName(e.target.value)}
                              className="w-full bg-zinc-900 border border-white/5 rounded-2xl px-5 py-4 text-sm font-bold text-white outline-none focus:border-orange-500/30 transition-all appearance-none"
                            >
                              {availableSheets.map((sheet) => (
                                <option key={sheet.title} value={sheet.title}>{sheet.title}</option>
                              ))}
                            </select>
                            <p className="text-[9px] text-zinc-600 pl-1">
                              Select the specific tab/leaf containing the workouts you want Coach Nik's AI to map.
                            </p>
                          </div>
                        </div>

                        <div className="flex gap-4">
                          <button
                            onClick={() => setImportStep('url')}
                            className="bg-zinc-900 border border-white/5 hover:bg-zinc-800 text-zinc-400 py-4 px-6 rounded-2xl text-xs font-black uppercase tracking-widest transition-all"
                          >
                            Back
                          </button>
                          <button
                            onClick={handleImportSheetTab}
                            disabled={isFetchingSheet || !selectedSheetName}
                            className="flex-1 bg-orange-500 hover:bg-orange-600 disabled:opacity-45 text-white font-black py-4 px-6 rounded-2xl transition-all flex items-center justify-center gap-3 shadow-xl"
                          >
                            {isFetchingSheet ? (
                              <Loader2 className="w-5 h-5 animate-spin" />
                            ) : (
                              <Sparkles className="w-5 h-5" />
                            )}
                            <span className="uppercase text-xs tracking-widest">Assemble with AI</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Step 3: Preview Parsed Result */}
                    {importStep === 'preview' && parsedProgram && (
                      <div className="space-y-8">
                        {/* Summary Block */}
                        <div className="bg-zinc-950 p-8 rounded-[40px] border border-white/5 space-y-4">
                          <div className="flex flex-col md:flex-row justify-between md:items-start gap-4">
                            <div>
                              <span className="px-2.5 py-1 bg-orange-500/15 text-orange-500 text-[8px] font-black rounded-lg uppercase tracking-widest inline-block mb-2">
                                {parsedProgram.category || 'General'}
                              </span>
                              <h5 className="text-xl font-black text-white uppercase italic tracking-tighter leading-tight mb-2">
                                {parsedProgram.name || 'Parsed Protocol'}
                              </h5>
                              <p className="text-xs text-zinc-400 font-medium leading-relaxed italic max-w-2xl">
                                "{parsedProgram.description || 'Custom coaching plan mapped from Spreadsheet cells.'}"
                              </p>
                            </div>

                            {/* Segment Selection */}
                            {parsedProgram.weeks?.[0]?.days?.length > 1 && (
                              <div className="bg-zinc-900 border border-white/5 rounded-2xl p-4 space-y-2 min-w-[220px]">
                                <label className="text-[9px] text-zinc-500 uppercase tracking-widest font-black block">Choose Segment / Day</label>
                                <select
                                  value={selectedDayToImport}
                                  onChange={(e) => setSelectedDayToImport(parseInt(e.target.value))}
                                  className="bg-black border border-white/5 text-xs text-white p-2.5 w-full rounded-xl outline-none font-bold"
                                >
                                  {parsedProgram.weeks[0].days.map((day: any) => (
                                    <option key={day.dayNumber} value={day.dayNumber}>
                                      {day.label || `Day ${day.dayNumber}`}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Exercises List preview */}
                        <div className="space-y-4">
                          <h4 className="text-xs font-black text-zinc-500 uppercase tracking-[0.2em] pl-1">Parsed Exercise Sequence</h4>
                          <div className="bg-zinc-950 rounded-[32px] border border-white/5 divide-y divide-white/5 overflow-hidden">
                            {(parsedProgram.weeks?.[0]?.days?.find((d: any) => d.dayNumber === selectedDayToImport) || parsedProgram.weeks?.[0]?.days?.[0])?.exercises?.map((exer: any, idx: number) => (
                              <div key={idx} className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 group hover:bg-zinc-900/30 transition-all">
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[10px] font-mono text-zinc-600 bg-zinc-900 px-2 py-0.5 rounded-md">{idx + 1}</span>
                                    <h6 className="font-bold text-sm text-white">{exer.name}</h6>
                                    {exer.block && (
                                      <span className="text-[7.5px] font-black uppercase px-2 py-0.5 bg-orange-500/10 text-orange-500 border border-orange-500/20 rounded-md">
                                        {exer.block}
                                      </span>
                                    )}
                                  </div>
                                  {exer.coachNote && (
                                    <p className="text-xs text-zinc-500 font-medium italic">"{exer.coachNote}"</p>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-bold text-zinc-400">
                                  <span className="bg-zinc-900/50 px-3 py-1.5 rounded-xl border border-white/5">
                                    <span className="text-zinc-600 font-black mr-1 text-[9px] uppercase tracking-wider">Sets</span> {exer.sets}
                                  </span>
                                  <span className="bg-zinc-900/50 px-3 py-1.5 rounded-xl border border-white/5">
                                    <span className="text-zinc-600 font-black mr-1 text-[9px] uppercase tracking-wider">Reps</span> {exer.reps}
                                  </span>
                                  {exer.weight && (
                                    <span className="bg-zinc-900/50 px-3 py-1.5 rounded-xl border border-white/5">
                                      <span className="text-zinc-600 font-black mr-1 text-[9px] uppercase tracking-wider">Load</span> {exer.weight}
                                    </span>
                                  )}
                                  {exer.rest && (
                                    <span className="bg-zinc-900/50 px-3 py-1.5 rounded-xl border border-white/5">
                                      <span className="text-zinc-600 font-black mr-1 text-[9px] uppercase tracking-wider">Rest</span> {exer.rest}
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Final CTAs */}
                        <div className="flex flex-col sm:flex-row gap-4">
                          <button
                            onClick={() => setImportStep('sheets_list')}
                            className="bg-zinc-900 border border-white/5 hover:bg-zinc-800 text-zinc-400 py-4 px-6 rounded-2xl text-xs font-black uppercase tracking-widest transition-all"
                          >
                            Change Sheet/Tab
                          </button>

                          <button
                            onClick={handleSaveParsedAsTemplate}
                            disabled={saving}
                            className="flex-1 bg-zinc-800 hover:bg-zinc-750 border border-white/5 text-white py-4 px-6 rounded-2xl text-xs font-black uppercase tracking-widest transition-all flex items-center justify-center gap-3"
                          >
                            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            Commit directly to Vault
                          </button>

                          <button
                            onClick={handleApplyParsedToWorkout}
                            className="flex-1 bg-orange-500 hover:bg-orange-600 text-white py-4 px-8 rounded-2xl text-xs font-black uppercase tracking-widest transition-all flex items-center justify-center gap-3 shadow-xl"
                          >
                            <Download className="w-4 h-4" />
                            Deploy to current editor
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {activeVideo && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setActiveVideo(null)}
              className="absolute inset-0 bg-black/95 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-5xl aspect-video bg-black rounded-[40px] overflow-hidden border border-white/10 shadow-2xl"
            >
              <iframe
                src={`https://www.youtube.com/embed/${getYouTubeId(activeVideo.url)}?autoplay=1&mute=1&rel=0`}
                className="w-full h-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
              <div className="absolute top-6 left-6 right-6 flex items-start justify-between pointer-events-none">
                <div className="bg-black/60 backdrop-blur-md px-6 py-3 rounded-2xl border border-white/10">
                  <h3 className="text-sm font-black uppercase tracking-tight text-white">{activeVideo.title}</h3>
                  <p className="text-[10px] text-orange-500 font-black uppercase tracking-widest mt-0.5">High Performance Demo</p>
                </div>
                <button 
                  onClick={() => setActiveVideo(null)}
                  className="p-3 bg-black/60 backdrop-blur-md rounded-2xl text-white hover:text-orange-500 border border-white/10 transition-all pointer-events-auto"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {videoSearchConfig && videoSearchConfig.isOpen && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setVideoSearchConfig(null)}
              className="absolute inset-0 bg-black/95 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-3xl bg-zinc-900 border border-white/10 rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[85vh] z-[131]"
            >
              {/* Header */}
              <div className="p-6 md:p-8 border-b border-white/5 bg-zinc-950/40 flex items-center justify-between">
                <div>
                  <h3 className="font-black text-xl md:text-2xl uppercase italic tracking-tighter text-white flex items-center gap-2">
                    <Youtube className="w-6 h-6 text-red-500 shrink-0" />
                    DEMO VIDEO SEARCH <span className="text-zinc-500">ENGINE</span>
                  </h3>
                  <p className="text-orange-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">
                    Powered by Gemini Search Grounding
                  </p>
                </div>
                <button 
                  onClick={() => setVideoSearchConfig(null)} 
                  className="p-2.5 bg-zinc-950 rounded-2xl text-zinc-500 hover:text-white border border-white/5 transition-all"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 md:p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1">
                {/* Search query input */}
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                    Search Phrase
                  </label>
                  <div className="flex gap-3">
                    <input
                      type="text"
                      value={modalSearchQuery}
                      onChange={(e) => setModalSearchQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleModalSearch(modalSearchQuery)}
                      placeholder="e.g. Barbell Squat Form"
                      className="flex-1 bg-zinc-950 border border-white/10 rounded-2xl px-5 py-4 text-sm text-white font-bold outline-none focus:border-orange-500/40 transition-all placeholder:text-zinc-700"
                    />
                    <button
                      onClick={() => handleModalSearch(modalSearchQuery)}
                      disabled={isModalSearching}
                      className="px-6 py-4 bg-orange-500 hover:bg-orange-600 text-white font-black uppercase text-xs tracking-widest rounded-2xl transition-all shadow-lg shadow-orange-500/10 flex items-center justify-center gap-2 disabled:opacity-40"
                    >
                      {isModalSearching ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Search className="w-4 h-4" />
                      )}
                      <span>Search</span>
                    </button>
                  </div>
                </div>

                {/* Search Results list */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                      Suggested Video Results
                    </h4>
                    {modalSearchResults.length > 0 && (
                      <span className="text-[9px] text-zinc-500 bg-zinc-950 px-2.5 py-1 rounded-full border border-white/5 font-mono">
                        {modalSearchResults.length} Options Found
                      </span>
                    )}
                  </div>

                  {isModalSearching ? (
                    <div className="py-12 flex flex-col items-center justify-center space-y-4 border border-white/5 border-dashed rounded-3xl bg-zinc-950/30">
                      <div className="w-10 h-10 border-4 border-orange-500/20 border-t-orange-500 rounded-full animate-spin" />
                      <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 animate-pulse">
                        Scanning Web Index for High Quality Form Guides...
                      </p>
                    </div>
                  ) : modalSearchResults.length > 0 ? (
                    <div className="space-y-3.5 max-h-[350px] overflow-y-auto pr-1">
                      {modalSearchResults.map((video, vIdx) => {
                        const videoId = getYouTubeId(video.url);
                        const isShorts = video.url.includes('/shorts/');
                        const isCurrentlyPreviewing = previewingId === videoId;
                        
                        return (
                          <div 
                            key={vIdx}
                            className="bg-zinc-950/80 border border-white/5 rounded-3xl p-4 flex flex-col md:flex-row gap-4 hover:border-orange-500/20 transition-all items-center"
                          >
                            {/* Left: Thumbnail / Embed */}
                            {videoId ? (
                              <div className="relative w-full md:w-44 aspect-video rounded-2xl overflow-hidden bg-zinc-900 border border-white/5 shrink-0">
                                {isCurrentlyPreviewing ? (
                                  <iframe
                                    src={`https://www.youtube.com/embed/${videoId}?autoplay=1&mute=1&rel=0`}
                                    className="w-full h-full"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                  />
                                ) : (
                                  <div className="relative w-full h-full group/preview cursor-pointer" onClick={() => setPreviewingId(videoId)}>
                                    <img 
                                      src={`https://img.youtube.com/vi/${videoId}/mqdefault.jpg`} 
                                      alt="Thumbnail" 
                                      className="w-full h-full object-cover opacity-60 group-hover/preview:opacity-85 transition-opacity"
                                      referrerPolicy="no-referrer"
                                    />
                                    <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                                      <div className="p-2.5 bg-black/60 backdrop-blur-md rounded-full border border-white/10 group-hover/preview:scale-110 transition-transform">
                                        <Play className="w-4 h-4 text-orange-500 fill-current" />
                                      </div>
                                    </div>
                                    {isShorts && (
                                      <div className="absolute bottom-2 right-2 bg-red-600 text-[8px] font-black uppercase px-1.5 py-0.5 rounded text-white tracking-widest">
                                        Shorts
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="w-full md:w-44 aspect-video rounded-2xl bg-zinc-900 border border-white/5 flex items-center justify-center text-zinc-700 font-mono text-[9px] uppercase shrink-0">
                                Link Preview N/A
                              </div>
                            )}

                            {/* Middle: Details */}
                            <div className="flex-1 min-w-0 text-center md:text-left space-y-1">
                              <span className="text-[9px] font-black uppercase px-2 py-0.5 bg-white/5 rounded border border-white/5 text-zinc-400">
                                {video.channel || 'Verified Source'}
                              </span>
                              <h5 className="font-bold text-white text-sm tracking-tight leading-tight line-clamp-2 uppercase mt-1">
                                {video.title}
                              </h5>
                              <p className="text-[10px] text-zinc-500 font-mono truncate">
                                {video.url}
                              </p>
                            </div>

                            {/* Right: Select Action */}
                            <div className="shrink-0 flex flex-row md:flex-col gap-2">
                              <button
                                onClick={() => {
                                  videoSearchConfig.onSelect(video.url);
                                  setVideoSearchConfig(null);
                                  showToast('Exercise Video Configured!');
                                }}
                                className="px-4 py-2.5 bg-orange-500/10 hover:bg-orange-500 border border-orange-500/20 text-orange-500 hover:text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all"
                              >
                                Select Video
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-12 border border-dashed border-white/5 rounded-3xl text-center space-y-2 bg-zinc-950/10">
                      <p className="text-xs font-black uppercase tracking-tight text-zinc-500">
                        No active results loaded
                      </p>
                      <p className="text-[10px] text-zinc-600 font-medium max-w-sm mx-auto">
                        Type the exercise above and hit search to query high quality form guides from fitness authorities.
                      </p>
                    </div>
                  )}
                </div>

                {/* Manual paste field option as requested */}
                <div className="pt-4 border-t border-white/5 space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">
                    Or Manually Paste a Link
                  </label>
                  <div className="flex gap-3">
                    <input
                      type="text"
                      defaultValue={videoSearchConfig.currentUrl}
                      id="manualVideoUrlInput"
                      placeholder="Paste YouTube, YouTube Shorts, or Vimeo URL..."
                      className="flex-1 bg-zinc-950 border border-white/10 rounded-2xl px-5 py-4 text-xs text-white font-mono outline-none focus:border-orange-500/40 transition-all placeholder:text-zinc-700"
                    />
                    <button
                      onClick={() => {
                        const inputEl = document.getElementById('manualVideoUrlInput') as HTMLInputElement;
                        if (inputEl) {
                          videoSearchConfig.onSelect(inputEl.value.trim());
                          setVideoSearchConfig(null);
                          showToast('Custom Link Applied!');
                        }
                      }}
                      className="px-6 py-4 bg-zinc-950 hover:bg-white hover:text-zinc-950 text-white font-black uppercase text-xs tracking-widest rounded-2xl border border-white/5 transition-all flex items-center justify-center"
                    >
                      Apply Link
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showDuplicateModal && initialWorkout && (
          <DuplicateWorkoutModal
            workout={initialWorkout}
            clients={clients}
            onClose={() => setShowDuplicateModal(false)}
            onDuplicate={() => {
              setShowDuplicateModal(false);
              showToast('Protocol Replicated Successfully!');
            }}
            showToast={showToast}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showAddExerciseFromVaultModal && (
          <div className="fixed inset-0 z-[115] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAddExerciseFromVaultModal(false)}
              className="absolute inset-0 bg-black/90 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-4xl bg-zinc-900 border border-white/10 rounded-[48px] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
            >
              {/* Header */}
              <div className="p-8 border-b border-white/5 bg-zinc-950/40 flex items-center justify-between">
                <div className="space-y-1">
                  <h3 className="font-black text-2xl uppercase italic tracking-tighter text-white flex items-center gap-3">
                    <Copy className="w-6 h-6 text-orange-500" />
                    CLONE EXERCISES <span className="text-zinc-500">FROM VAULT</span>
                  </h3>
                  <p className="text-[10px] text-zinc-500 uppercase tracking-widest font-black">
                    Select a protocol, find the exercise, and duplicate its exact targets & video link.
                  </p>
                </div>
                <button
                  onClick={() => setShowAddExerciseFromVaultModal(false)}
                  className="p-3 bg-zinc-950 rounded-2xl text-zinc-500 hover:text-white transition-all border border-white/5"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Source Categories Selection */}
              <div className="px-8 pt-6 pb-2 border-b border-white/5 bg-zinc-950/20 flex flex-wrap gap-4 items-center justify-between">
                <div className="flex flex-wrap gap-2 p-1 bg-zinc-950 border border-white/5 rounded-2xl w-fit">
                  <button
                    onClick={() => {
                      setVaultExerciseTab('custom');
                      setSelectedVaultProtocolId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      vaultExerciseTab === 'custom' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    My Workouts
                  </button>
                  <button
                    onClick={() => {
                      setVaultExerciseTab('curated');
                      setSelectedVaultProtocolId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      vaultExerciseTab === 'curated' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    Curated Classics
                  </button>
                  <button
                    onClick={() => {
                      setVaultExerciseTab('programs');
                      setSelectedVaultProtocolId('');
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                      vaultExerciseTab === 'programs' ? "bg-orange-500 text-white shadow-lg shadow-orange-500/20" : "text-zinc-500 hover:text-white"
                    )}
                  >
                    Programs & Splits
                  </button>
                </div>
                
                <span className="text-[10px] font-mono font-black text-zinc-650 uppercase tracking-widest">
                  {vaultExerciseTab === 'custom' ? `Total: ${templates.length} Saved` : vaultExerciseTab === 'curated' ? `Total: ${WORKOUT_TEMPLATES.length} Classics` : `Total: ${dbProgramTemplates.length + WEEKLY_PROGRAMS.length} Systems`}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-8 space-y-8 min-h-0 custom-scrollbar">
                {/* Protocol Selector and Preview */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start h-full min-h-[400px]">
                  
                  {/* Left Column: List Protocols */}
                  <div className="md:col-span-1 space-y-3 bg-zinc-950/40 p-4 border border-white/5 rounded-3xl h-full max-h-[380px] overflow-y-auto custom-scrollbar">
                    <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block px-2 mb-2">Select Target Protocol:</span>
                    
                    {vaultExerciseTab === 'custom' && (
                      templates.map((t) => (
                        <button
                          key={t.id}
                          onClick={() => setSelectedVaultProtocolId(t.id || '')}
                          className={cn(
                            "w-full text-left p-3.5 rounded-2xl border transition-all text-sm font-bold flex flex-col gap-1",
                            selectedVaultProtocolId === t.id 
                              ? "bg-orange-500/10 border-orange-500/40 text-white" 
                              : "bg-zinc-900 border-white/5 text-zinc-400 hover:text-white hover:bg-zinc-850"
                          )}
                        >
                          <span className="font-extrabold uppercase italic tracking-tight line-clamp-1">{t.name}</span>
                          <span className="text-[9px] text-zinc-500 uppercase tracking-wider">{t.category || 'General'} • {t.exercises?.length || 0} Ex.</span>
                        </button>
                      ))
                    )}

                    {vaultExerciseTab === 'curated' && (
                      WORKOUT_TEMPLATES.map((t) => (
                        <button
                          key={t.id || t.name}
                          onClick={() => setSelectedVaultProtocolId(t.id || t.name)}
                          className={cn(
                            "w-full text-left p-3.5 rounded-2xl border transition-all text-sm font-bold flex flex-col gap-1",
                            selectedVaultProtocolId === (t.id || t.name) 
                              ? "bg-orange-500/10 border-orange-500/40 text-white" 
                              : "bg-zinc-900 border-white/5 text-zinc-400 hover:text-white hover:bg-zinc-850"
                          )}
                        >
                          <span className="font-extrabold uppercase italic tracking-tight line-clamp-1">{t.name}</span>
                          <span className="text-[9px] text-zinc-500 uppercase tracking-wider">{t.category || 'General'} • {t.exercises?.length || 0} Ex.</span>
                        </button>
                      ))
                    )}

                    {vaultExerciseTab === 'programs' && (() => {
                      const allProgramsCombined = [...WEEKLY_PROGRAMS, ...dbProgramTemplates];
                      return allProgramsCombined.map((p) => {
                        const pid = p.id || p.name;
                        return (
                          <button
                            key={pid}
                            onClick={() => {
                              setSelectedVaultProtocolId(pid);
                              setSelectedProgramWeekIdx(0);
                              setSelectedProgramDayIdx(0);
                            }}
                            className={cn(
                              "w-full text-left p-3.5 rounded-2xl border transition-all text-sm font-bold flex flex-col gap-1",
                              selectedVaultProtocolId === pid 
                                ? "bg-orange-500/10 border-orange-500/40 text-white" 
                                : "bg-zinc-900 border-white/5 text-zinc-400 hover:text-white hover:bg-zinc-850"
                            )}
                          >
                            <span className="font-extrabold uppercase italic tracking-tight line-clamp-1">{p.name}</span>
                            <span className="text-[9px] text-purple-400 uppercase tracking-widest">Program • {p.category || 'Fitness'}</span>
                          </button>
                        );
                      });
                    })()}

                    {/* Empty lists handling */}
                    {vaultExerciseTab === 'custom' && templates.length === 0 && (
                      <p className="text-xs text-zinc-650 text-center py-10 uppercase tracking-wider font-extrabold">My Workouts Vault is empty</p>
                    )}
                  </div>

                  {/* Right Column: Exercises Preview & Duplication */}
                  <div className="md:col-span-2 space-y-4 h-full max-h-[380px] overflow-y-auto custom-scrollbar flex flex-col">
                    {selectedVaultProtocolId ? (() => {
                      let currentExercises: Exercise[] = [];

                      if (vaultExerciseTab === 'custom') {
                        const match = templates.find(t => t.id === selectedVaultProtocolId);
                        if (match) {
                          currentExercises = match.exercises || [];
                        }
                      } else if (vaultExerciseTab === 'curated') {
                        const match = WORKOUT_TEMPLATES.find(t => (t.id || t.name) === selectedVaultProtocolId);
                        if (match) {
                          currentExercises = match.exercises || [];
                        }
                      } else {
                        // Program Split
                        const allProgramsCombined = [...WEEKLY_PROGRAMS, ...dbProgramTemplates];
                        const match = allProgramsCombined.find(p => (p.id || p.name) === selectedVaultProtocolId);
                        if (match) {
                          const week = match.weeks?.[selectedProgramWeekIdx];
                          const day = week?.days?.[selectedProgramDayIdx];
                          currentExercises = day?.exercises || [];
                        }
                      }

                      return (
                        <div className="space-y-4 flex-1">
                          
                          {/* Program Day Selectors */}
                          {vaultExerciseTab === 'programs' && (() => {
                            const allProgramsCombined = [...WEEKLY_PROGRAMS, ...dbProgramTemplates];
                            const match = allProgramsCombined.find(p => (p.id || p.name) === selectedVaultProtocolId);
                            if (!match) return null;
                            const days = match.weeks?.[0]?.days || [];
                            return (
                              <div className="bg-zinc-950 p-4 border border-white/5 rounded-3xl space-y-3">
                                <span className="text-[9px] font-black uppercase text-orange-500 tracking-wider block">Choose Training Day:</span>
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                  {days.map((day: any, dIdx: number) => (
                                    <button
                                      key={dIdx}
                                      onClick={() => {
                                        setSelectedProgramDayIdx(dIdx);
                                      }}
                                      className={cn(
                                        "px-3 py-2 text-[10px] font-black uppercase tracking-wider rounded-xl border text-center transition-all truncate",
                                        selectedProgramDayIdx === dIdx 
                                          ? "bg-purple-500/20 border-purple-500/40 text-purple-400" 
                                          : "bg-zinc-900 border-white/5 text-zinc-500 hover:text-zinc-300"
                                      )}
                                      title={day.label || `Day ${day.dayNumber}`}
                                    >
                                      {day.label || `Day ${day.dayNumber}`}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })()}

                          {/* Exercise listing */}
                          <div className="space-y-3">
                            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block px-1">
                              Exercises ({currentExercises.length} Total):
                            </span>
                            
                            {currentExercises.length === 0 ? (
                              <p className="text-xs text-zinc-650 italic p-6 text-center border border-dashed border-white/5 rounded-3xl">
                                No exercise logs found in this specific sequence.
                              </p>
                            ) : (
                              currentExercises.map((ex, exIdx) => {
                                const hasVideo = !!ex.youtubeLink;
                                return (
                                  <div 
                                    key={exIdx} 
                                    className="p-4 bg-zinc-950 border border-white/5 hover:border-orange-500/20 rounded-3xl flex items-center justify-between gap-4 transition-all"
                                  >
                                    <div className="flex-1 min-w-0 space-y-1">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <h5 className="font-extrabold text-sm text-white uppercase italic tracking-tight">{ex.name}</h5>
                                        {hasVideo && (
                                          <span className="px-1.5 py-0.5 bg-red-500/10 text-red-500 border border-red-500/25 rounded text-[8px] font-black uppercase tracking-widest flex items-center gap-1 shrink-0">
                                            <Youtube className="w-2.5 h-2.5" />
                                            Video Linked
                                          </span>
                                        )}
                                      </div>
                                      
                                      <div className="flex items-center gap-x-4 gap-y-1 text-[10px] text-zinc-500 font-medium flex-wrap">
                                        <span>Sets: <strong className="text-zinc-300 font-bold">{ex.sets}</strong></span>
                                        <span>Reps: <strong className="text-zinc-300 font-bold">{ex.reps}</strong></span>
                                        {ex.weight && <span>Weight: <strong className="text-zinc-300 font-bold">{ex.weight}</strong></span>}
                                        {ex.rest && <span>Rest: <strong className="text-zinc-300 font-bold">{ex.rest}</strong></span>}
                                      </div>
                                      
                                      {ex.coachNote && (
                                        <p className="text-[10px] text-zinc-550 italic truncate max-w-sm">"Note: {ex.coachNote}"</p>
                                      )}
                                    </div>

                                    <button
                                      onClick={() => {
                                        setExercises((prev) => [
                                          ...prev,
                                          {
                                            name: ex.name,
                                            youtubeLink: ex.youtubeLink || '',
                                            sets: ex.sets || 3,
                                            reps: ex.reps || '12',
                                            weight: ex.weight || '',
                                            rest: ex.rest || '60s',
                                            coachNote: ex.coachNote || ''
                                          }
                                        ]);
                                        showToast(`Added duplicate of "${ex.name}" to this active protocol!`);
                                      }}
                                      className="p-3 bg-orange-500/10 hover:bg-orange-500 text-orange-500 hover:text-white rounded-2xl transition-all border border-orange-500/10 shrink-0 flex items-center gap-2 text-[10px] font-black uppercase tracking-wider"
                                      title="Duplicate to current workout"
                                    >
                                      <Plus className="w-4 h-4" />
                                      <span className="hidden sm:inline">Add</span>
                                    </button>
                                  </div>
                                );
                              })
                            )}
                          </div>

                        </div>
                      );
                    })() : (
                      <div className="flex-1 flex flex-col items-center justify-center py-16 text-center">
                        <div className="w-16 h-16 rounded-full bg-zinc-950 border border-white/5 flex items-center justify-center mb-4">
                          <Copy className="w-6 h-6 text-zinc-700" />
                        </div>
                        <p className="text-xs uppercase font-black text-zinc-500 tracking-wider">No Protocol Selected</p>
                        <p className="text-[10px] text-zinc-700 max-w-xs leading-relaxed mt-1">
                          Select a protocol from the left pane to preview its exercises, review target metrics and youtube videos, then import any exercise immediately.
                        </p>
                      </div>
                    )}
                  </div>

                </div>
              </div>

              {/* Footer */}
              <div className="p-6 border-t border-white/5 bg-zinc-950/40 text-center">
                <span className="text-[9px] text-zinc-600 font-mono uppercase tracking-[0.2em]">
                  Pro Coach Vault Replication Utility
                </span>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

const GoalsManager = ({ client, habits, goals, logs, onMutated }: { client: UserProfile, habits: Habit[], goals: Goal[], logs: HabitLog[], onMutated?: () => void }) => {
  const [showAddHabit, setShowAddHabit] = useState(false);
  const [newHabit, setNewHabit] = useState({ title: '', frequency: 'daily', category: 'health' });
  const [newGoal, setNewGoal] = useState({ title: '', targetValue: 0, unit: '', deadline: '', category: 'fitness' });
  const [showAddGoal, setShowAddGoal] = useState(false);

  const handleAddHabit = async () => {
    if (!newHabit.title) return;
    try {
      await addDoc(collection(db, 'habits'), sanitizeFirestorePayload({
        clientId: client.uid,
        ...newHabit,
        active: true,
        createdAt: serverTimestamp()
      }));
      setNewHabit({ title: '', frequency: 'daily', category: 'health' });
      setShowAddHabit(false);
      onMutated?.();
    } catch (e) {
      console.error(e);
    }
  };

  const handleAddGoal = async () => {
    if (!newGoal.title) return;
    try {
      await addDoc(collection(db, 'goals'), sanitizeFirestorePayload({
        clientId: client.uid,
        ...newGoal,
        currentValue: 0,
        status: 'in-progress',
        createdAt: serverTimestamp()
      }));
      setNewGoal({ title: '', targetValue: 0, unit: '', deadline: '', category: 'fitness' });
      setShowAddGoal(false);
      onMutated?.();
    } catch (e) {
      console.error(e);
    }
  };

  const toggleHabitActive = async (habitId: string, currentStatus: boolean) => {
    try {
      await updateDoc(doc(db, 'habits', habitId), { active: !currentStatus });
      onMutated?.();
    } catch (e) {
       console.error(e);
    }
  };

  const deleteGoal = async (goalId: string) => {
    try {
      await deleteDoc(doc(db, 'goals', goalId));
      onMutated?.();
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="space-y-8 pb-12">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {/* Habits Section */}
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-[40px] p-8 space-y-8">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <h3 className="text-xl font-bold flex items-center gap-2">
                <Zap className="w-5 h-5 text-orange-500" />
                Athlete Rituals
              </h3>
              <p className="text-zinc-500 text-xs font-medium uppercase tracking-widest">Defined Consistency Patterns</p>
            </div>
            <button onClick={() => setShowAddHabit(true)} className="p-3 bg-zinc-800 hover:bg-zinc-700 rounded-2xl text-zinc-400 transition-all">
              <Plus className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-4">
            {habits.map(h => (
              <div key={h.id} className="flex items-center justify-between p-5 bg-zinc-900 border border-white/5 rounded-3xl group">
                <div className="flex items-center gap-4">
                  <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center", h.active ? "bg-orange-500/10 text-orange-500" : "bg-zinc-800 text-zinc-600")}>
                    <Circle className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="font-bold">{h.title}</p>
                    <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500">{h.frequency}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                   <button 
                    onClick={() => toggleHabitActive(h.id!, h.active)}
                    className={cn(
                      "px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all",
                      h.active ? "bg-green-500/10 text-green-500" : "bg-red-500/10 text-red-500"
                    )}
                   >
                     {h.active ? 'Active' : 'Paused'}
                   </button>
                </div>
              </div>
            ))}
            {habits.length === 0 && <p className="text-center py-8 text-zinc-600 italic font-medium">No rituals defined for this athlete.</p>}
          </div>
        </section>

        {/* Goals Section */}
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-[40px] p-8 space-y-8">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <h3 className="text-xl font-bold flex items-center gap-2">
                <Target className="w-5 h-5 text-blue-500" />
                Performance Milestones
              </h3>
              <p className="text-zinc-500 text-xs font-medium uppercase tracking-widest">High-Impact Objectives</p>
            </div>
            <button onClick={() => setShowAddGoal(true)} className="p-3 bg-zinc-800 hover:bg-zinc-700 rounded-2xl text-zinc-400 transition-all">
              <Plus className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-6">
            {goals.map(g => (
              <div key={g.id} className="p-6 bg-zinc-900 border border-white/5 rounded-3xl space-y-4">
                <div className="flex justify-between items-start">
                  <div>
                    <h4 className="font-bold text-lg">{g.title}</h4>
                    <div className="flex gap-2 mt-1">
                      <span className="text-[9px] font-black uppercase tracking-widest bg-zinc-950 px-2 py-0.5 rounded border border-zinc-800 text-zinc-500">{g.category}</span>
                      {g.deadline && <span className="text-[9px] font-black uppercase tracking-widest text-zinc-500 flex items-center gap-1"><Clock className="w-3 h-3" /> {g.deadline}</span>}
                    </div>
                  </div>
                  <button onClick={() => deleteGoal(g.id!)} className="p-2 text-zinc-700 hover:text-red-500 transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                
                <div className="space-y-2">
                  <div className="flex justify-between text-[10px] font-black uppercase text-zinc-500">
                    <span>Performance</span>
                    <span>{Math.round(((g.currentValue || 0) / (g.targetValue || 1)) * 100)}%</span>
                  </div>
                  <div className="h-2 bg-zinc-950 rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-blue-500 rounded-full transition-all" 
                      style={{ width: `${Math.min(((g.currentValue || 0) / (g.targetValue || 1)) * 100, 100)}%` }} 
                    />
                  </div>
                </div>
                <div className="flex justify-between items-end">
                   <p className="text-xs font-bold text-zinc-500">Current: <span className="text-white">{g.currentValue || 0} {g.unit}</span></p>
                   <p className="text-xs font-bold text-zinc-500">Target: <span className="text-white">{g.targetValue} {g.unit}</span></p>
                </div>
              </div>
            ))}
            {goals.length === 0 && <p className="text-center py-8 text-zinc-600 italic font-medium">No performance milestones set.</p>}
          </div>
        </section>
      </div>

      {/* Add Habit Modal */}
      {showAddHabit && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setShowAddHabit(false)} />
          <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-[40px] p-8 space-y-6">
            <h3 className="text-2xl font-black uppercase tracking-tighter italic text-orange-500">Define Ritual</h3>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Habit Title</label>
                <input 
                  value={newHabit.title}
                  onChange={e => setNewHabit({...newHabit, title: e.target.value})}
                  className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500/50"
                  placeholder="e.g. 5am Wake Up"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                 <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Frequency</label>
                  <select 
                    value={newHabit.frequency}
                    onChange={e => setNewHabit({ ...newHabit, frequency: e.target.value })}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500/50 appearance-none"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Category</label>
                  <select 
                    value={newHabit.category}
                    onChange={e => setNewHabit({ ...newHabit, category: e.target.value })}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500/50 appearance-none"
                  >
                    <option value="health">Health</option>
                    <option value="fitness">Fitness</option>
                    <option value="performance">Performance</option>
                  </select>
                </div>
              </div>
            </div>
            <button onClick={handleAddHabit} className="w-full py-5 bg-orange-500 text-white font-black uppercase tracking-widest rounded-2xl hover:scale-[1.02] transition-all shadow-2xl shadow-orange-500/20">
              Inject Ritual
            </button>
          </div>
        </div>
      )}

      {/* Add Goal Modal */}
      {showAddGoal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setShowAddGoal(false)} />
          <div className="relative w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-[40px] p-8 space-y-6">
            <h3 className="text-2xl font-black uppercase tracking-tighter italic text-blue-500">Set Milestone</h3>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Objective</label>
                <input 
                  value={newGoal.title}
                  onChange={e => setNewGoal({...newGoal, title: e.target.value})}
                  className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-blue-500/50"
                  placeholder="e.g. Total Deadlift Volume"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                 <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Target</label>
                  <input 
                    type="number"
                    value={newGoal.targetValue}
                    onChange={e => setNewGoal({...newGoal, targetValue: Number(e.target.value)})}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-blue-500/50"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Unit</label>
                  <input 
                    value={newGoal.unit}
                    onChange={e => setNewGoal({...newGoal, unit: e.target.value})}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-blue-500/50"
                    placeholder="kg / km / etc"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Deadline</label>
                <input 
                  type="date"
                  value={newGoal.deadline}
                  onChange={e => setNewGoal({...newGoal, deadline: e.target.value})}
                  className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-blue-500/50"
                />
              </div>
            </div>
            <button onClick={handleAddGoal} className="w-full py-5 bg-blue-600 text-white font-black uppercase tracking-widest rounded-2xl hover:scale-[1.02] transition-all shadow-2xl shadow-blue-500/20">
              Establish Milestone
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

function NutritionHistory({ metrics }: { metrics: BodyMetrics[] }) {
  const sortedMetrics = useMemo(() => {
    return [...metrics].sort((a, b) => b.date.localeCompare(a.date));
  }, [metrics]);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-[32px] p-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-xl font-bold flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-orange-500" />
            Athlete Nutrition Analytics
          </h3>
          <p className="text-zinc-500 text-xs">Day-wise caloric and macro-nutrient execution.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 px-3 py-1 bg-blue-500/10 border border-blue-500/20 rounded-full text-[10px] font-bold text-blue-500">
            <div className="w-1.5 h-1.5 bg-blue-500 rounded-full" /> Protein
          </span>
          <span className="flex items-center gap-1.5 px-3 py-1 bg-green-500/10 border border-green-500/20 rounded-full text-[10px] font-bold text-green-500">
            <div className="w-1.5 h-1.5 bg-green-500 rounded-full" /> Carbs
          </span>
          <span className="flex items-center gap-1.5 px-3 py-1 bg-yellow-500/10 border border-yellow-500/20 rounded-full text-[10px] font-bold text-yellow-500">
            <div className="w-1.5 h-1.5 bg-yellow-500 rounded-full" /> Fats
          </span>
        </div>
      </div>

      <div className="h-[250px] w-full bg-zinc-950/50 rounded-2xl p-4 border border-zinc-800/10 shadow-inner">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={[...metrics].slice(-14)}>
            <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
            <XAxis 
              dataKey="date" 
              stroke="#71717a" 
              fontSize={10} 
              tickFormatter={(str) => {
                try {
                  return format(parseISO(str), 'MMM d');
                } catch {
                  return str;
                }
              }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis 
              stroke="#71717a" 
              fontSize={10} 
              axisLine={false}
              tickLine={false}
            />
            <Tooltip 
              contentStyle={{ backgroundColor: '#18181b', border: '1px solid #27272a', borderRadius: '16px' }}
              itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
              cursor={{ fill: 'white', opacity: 0.05 }}
            />
            <Bar dataKey="protein" name="Protein" fill="#3b82f6" stackId="a" radius={[0, 0, 0, 0]} barSize={20} />
            <Bar dataKey="carbs" name="Carbs" fill="#22c55e" stackId="a" radius={[0, 0, 0, 0]} barSize={20} />
            <Bar dataKey="fats" name="Fats" fill="#eab308" stackId="a" radius={[4, 4, 0, 0]} barSize={20} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="overflow-x-auto hide-scrollbar -mx-8 px-8">
        <table className="w-full text-left border-collapse min-w-[600px]">
          <thead>
            <tr className="border-b border-zinc-800">
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500">Date</th>
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500 text-right">Calories</th>
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500 text-right">Protein</th>
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500 text-right">Carbs</th>
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500 text-right">Fats</th>
              <th className="pb-4 text-[10px] font-black uppercase tracking-widest text-zinc-500 text-right">Intensity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/30">
            {sortedMetrics.slice(0, 30).map((m) => (
              <tr key={m.id || m.date} className="group hover:bg-white/5 transition-all">
                <td className="py-4 text-xs font-bold text-zinc-400 group-hover:text-white transition-colors">
                  {format(parseISO(m.date), 'EEEE, MMM d')}
                </td>
                <td className="py-4 text-sm font-black text-right text-orange-500 italic">
                  {m.calories} <span className="text-[10px] not-italic text-zinc-600 font-bold ml-1">KCAL</span>
                </td>
                <td className="py-4 text-sm font-bold text-right text-blue-400">
                  {m.protein || 0}g
                </td>
                <td className="py-4 text-sm font-bold text-right text-green-400">
                  {m.carbs || 0}g
                </td>
                <td className="py-4 text-sm font-bold text-right text-yellow-400">
                  {m.fats || 0}g
                </td>
                <td className="py-4 text-right">
                  <div className="inline-flex h-1.5 w-12 bg-zinc-800 rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-orange-500" 
                      style={{ width: `${Math.min((m.calories / 3000) * 100, 100)}%` }} 
                    />
                  </div>
                </td>
              </tr>
            ))}
            {sortedMetrics.length === 0 && (
              <tr>
                <td colSpan={6} className="py-12 text-center text-zinc-600 italic text-sm">No nutrition logs detected for this athlete.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ClientDashboardView({ client }: { client: UserProfile }) {
  const [metrics, setMetrics] = useState<BodyMetrics[]>([]);
  const [meals, setMeals] = useState<any[]>([]);
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const consistencyData = useMemo(() => {
    const data = [];
    for (let i = 29; i >= 0; i--) {
      const date = subDays(new Date(), i);
      const dateStr = format(date, 'yyyy-MM-dd');
      
      const wasScheduled = workouts.find(w => w.scheduledDate === dateStr);
      const wasCompleted = feedback.find(f => {
        if (!f.createdAt) return false;
        const fDate = (f.createdAt as any).toDate ? (f.createdAt as any).toDate() : new Date(f.createdAt as any);
        return isSameDay(fDate, date);
      });

      let status = 'none';
      if (wasScheduled && wasCompleted) status = 'completed';
      else if (wasScheduled && !wasCompleted && date < startOfDay(new Date())) status = 'missed';
      else if (wasScheduled) status = 'scheduled';

      data.push({
        dateStr,
        displayDate: format(date, 'MMM d'),
        value: 1,
        status
      });
    }
    return data;
  }, [workouts, feedback]);

  const loadDashboardData = useCallback(async (forceRefresh = false) => {
    if (!client.uid || !auth.currentUser) return;
    setLoading(true);
    setError(null);
    try {
      const qMetrics = query(
        collection(db, 'metrics'),
        where('clientId', '==', client.uid),
        orderBy('date', 'desc'),
        limit(30)
      );
      const qMeals = query(
        collection(db, 'meals'),
        where('clientId', '==', client.uid),
        orderBy('date', 'desc'),
        limit(50)
      );

      const [metricsRes, mealsRes, workoutsRes, feedbackRes] = await Promise.allSettled([
        getDocs(qMetrics),
        getDocs(qMeals),
        fetchClientWorkouts(client.uid, forceRefresh),
        fetchClientFeedback(client.uid, forceRefresh),
      ]);

      const errs: string[] = [];
      if (metricsRes.status === 'fulfilled') {
        const data = metricsRes.value.docs.map(d => ({ id: d.id, ...d.data() }) as BodyMetrics);
        setMetrics(data.reverse());
      } else {
        errs.push(getReadableFirestoreError(metricsRes.reason));
      }

      if (mealsRes.status === 'fulfilled') {
        setMeals(mealsRes.value.docs.map(d => ({ id: d.id, ...d.data() })));
      } else {
        errs.push(getReadableFirestoreError(mealsRes.reason));
      }

      if (workoutsRes.status === 'fulfilled') {
        setWorkouts(workoutsRes.value);
      } else {
        errs.push(getReadableFirestoreError(workoutsRes.reason));
      }

      if (feedbackRes.status === 'fulfilled') {
        setFeedback(feedbackRes.value);
      } else {
        errs.push(getReadableFirestoreError(feedbackRes.reason));
      }

      if (errs.length > 0) setError(errs[0]);
    } catch (err) {
      setError(getReadableFirestoreError(err));
    } finally {
      setLoading(false);
    }
  }, [client.uid]);

  useEffect(() => {
    loadDashboardData(false);
  }, [loadDashboardData]);

  const latestMetrics = metrics[metrics.length - 1];

  if (loading && metrics.length === 0 && workouts.length === 0) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="w-8 h-8 animate-spin text-orange-500" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold uppercase tracking-widest text-zinc-500">
          Athlete Snapshot (Last 30 Days)
        </p>
        <button
          onClick={() => loadDashboardData(true)}
          disabled={loading}
          className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-[10px] font-black uppercase tracking-widest text-zinc-300 flex items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCcw className={cn("w-3 h-3", loading && "animate-spin")} />
          Refresh Analytics
        </button>
      </div>
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold px-4 py-3 rounded-2xl">
          {error}
        </div>
      )}
      {/* Stats Overview */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-zinc-900 p-4 rounded-2xl border border-zinc-800">
          <div className="flex items-center gap-2 text-zinc-500 mb-2">
            <Scale className="w-4 h-4" />
            <span className="text-[10px] font-bold uppercase">Weight</span>
          </div>
          <div className="text-2xl font-bold">{latestMetrics?.weight || client.weight || '--'} <span className="text-sm font-normal text-zinc-500">kg</span></div>
        </div>
        <div className="bg-zinc-900 p-4 rounded-2xl border border-zinc-800">
          <div className="flex items-center gap-2 text-zinc-500 mb-2">
            <Flame className="w-4 h-4" />
            <span className="text-[10px] font-bold uppercase">Calories</span>
          </div>
          <div className="text-2xl font-bold">{latestMetrics?.calories || 0} <span className="text-sm font-normal text-zinc-500">kcal</span></div>
        </div>
        <div className="bg-zinc-900 p-4 rounded-2xl border border-zinc-800">
          <div className="flex items-center gap-2 text-zinc-500 mb-2">
            <Droplets className="w-4 h-4" />
            <span className="text-[10px] font-bold uppercase">Water</span>
          </div>
          <div className="text-2xl font-bold">{latestMetrics?.waterIntake || 0} <span className="text-sm font-normal text-zinc-500">ml</span></div>
        </div>
        <div className="bg-zinc-900 p-4 rounded-2xl border border-zinc-800">
          <div className="flex items-center gap-2 text-zinc-500 mb-2">
            <Footprints className="w-4 h-4" />
            <span className="text-[10px] font-bold uppercase">Steps</span>
          </div>
          <div className="text-2xl font-bold">{latestMetrics?.stepCount || 0}</div>
        </div>
      </div>

      {/* Nutrition Breakdown */}
      <div className="bg-zinc-900 p-6 rounded-2xl border border-zinc-800">
        <h4 className="font-bold mb-4 flex items-center gap-2">
          <Flame className="w-4 h-4 text-orange-500" />
          Daily Nutrition Breakdown
        </h4>
        <div className="grid grid-cols-3 gap-4">
          <div className="space-y-1">
            <div className="text-[10px] text-zinc-500 uppercase font-bold">Protein</div>
            <div className="text-lg font-bold text-blue-400">{latestMetrics?.protein || 0}g</div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div className="h-full bg-blue-400" style={{ width: `${Math.min((latestMetrics?.protein || 0) / 2, 100)}%` }} />
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[10px] text-zinc-500 uppercase font-bold">Carbs</div>
            <div className="text-lg font-bold text-green-400">{latestMetrics?.carbs || 0}g</div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div className="h-full bg-green-400" style={{ width: `${Math.min((latestMetrics?.carbs || 0) / 3, 100)}%` }} />
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[10px] text-zinc-500 uppercase font-bold">Fats</div>
            <div className="text-lg font-bold text-yellow-400">{latestMetrics?.fats || 0}g</div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div className="h-full bg-yellow-400" style={{ width: `${Math.min((latestMetrics?.fats || 0) / 1, 100)}%` }} />
            </div>
          </div>
        </div>
      </div>

      {/* Weight Trend Chart */}
      <div className="bg-zinc-900 p-6 rounded-2xl border border-zinc-800">
        <h4 className="font-bold mb-6 flex items-center gap-2">
          <Activity className="w-4 h-4 text-orange-500" />
          Weight Progress (Last 30 Days)
        </h4>
        <div className="h-[300px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={metrics}>
              <defs>
                <linearGradient id="colorWeight" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f97316" stopOpacity={0.3}/>
                  <stop offset="95%" stopColor="#f97316" stopOpacity={0}/>
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
              <XAxis 
                dataKey="date" 
                stroke="#71717a" 
                fontSize={10} 
                tickFormatter={(str) => {
                  try {
                    return format(parseISO(str), 'MMM d');
                  } catch (e) {
                    return str;
                  }
                }}
              />
              <YAxis stroke="#71717a" fontSize={10} domain={['dataMin - 2', 'dataMax + 2']} />
              <Tooltip 
                contentStyle={{ backgroundColor: '#18181b', border: '1px solid #27272a', borderRadius: '12px' }}
                itemStyle={{ color: '#f97316' }}
              />
              <Area 
                type="monotone" 
                dataKey="weight" 
                stroke="#f97316" 
                strokeWidth={2}
                fillOpacity={1} 
                fill="url(#colorWeight)" 
                connectNulls
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Day-wise Nutrition History */}
      <NutritionHistory metrics={metrics} />

      {/* Workout Consistency Chart */}
      <div className="bg-zinc-900 p-6 rounded-2xl border border-zinc-800 space-y-6">
        <h4 className="font-bold flex items-center gap-2">
          <Calendar className="w-4 h-4 text-orange-500" />
          Workout Consistency (Last 30 Days)
        </h4>
        <div className="h-[200px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={consistencyData}>
              <XAxis dataKey="displayDate" hide />
              <YAxis hide domain={[0, 1]} />
              <Tooltip 
                cursor={{ fill: 'transparent' }}
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload;
                    return (
                      <div className="bg-zinc-950 border border-zinc-800 p-2 rounded-lg text-[10px] font-bold shadow-xl">
                        <p className="text-zinc-500 mb-1">{data.displayDate}</p>
                        <p className={cn(
                          "uppercase tracking-widest",
                          data.status === 'completed' ? "text-green-500" :
                          data.status === 'missed' ? "text-red-500" :
                          data.status === 'scheduled' ? "text-orange-500" : "text-zinc-700"
                        )}>
                          {data.status}
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Bar dataKey="value" radius={[4, 4, 4, 4]}>
                {consistencyData.map((entry, index) => (
                  <Cell 
                    key={`cell-${index}`} 
                    fill={
                      entry.status === 'completed' ? '#22c55e' : 
                      entry.status === 'missed' ? '#ef4444' : 
                      entry.status === 'scheduled' ? '#f97316' : '#27272a'
                    } 
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="flex items-center gap-6 justify-center pt-4 border-t border-zinc-800/50">
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full bg-green-500" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Completed</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full bg-red-500" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Missed</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full bg-orange-500" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Scheduled</span>
          </div>
        </div>
      </div>

      {/* Meal Logs Section for Coach */}
      <div className="space-y-4">
        <h4 className="font-bold flex items-center gap-2">
          <Utensils className="w-4 h-4 text-orange-500" />
          Client Meal History
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {meals.length > 0 ? (
            meals.map((meal) => (
              <div 
                key={meal.id} 
                className="bg-zinc-900 border border-zinc-800 rounded-3xl p-5 hover:border-zinc-700 transition-all group"
              >
                <div className="flex items-start gap-4">
                  {meal.imageURL && (
                    <div className="w-20 h-20 rounded-2xl overflow-hidden border border-zinc-800 flex-shrink-0">
                      <img src={meal.imageURL} alt={meal.name} className="w-full h-full object-cover" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <span className={cn(
                        "text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full border",
                        meal.type === 'Breakfast' ? "bg-orange-500/10 text-orange-500 border-orange-500/20" :
                        meal.type === 'Lunch' ? "bg-green-500/10 text-green-500 border-green-500/20" :
                        meal.type === 'Dinner' ? "bg-purple-500/10 text-purple-500 border-purple-500/20" :
                        "bg-blue-500/10 text-blue-500 border-blue-500/20"
                      )}>
                        {meal.type}
                      </span>
                      <span className="text-[10px] text-zinc-500 font-bold">
                        {format(parseISO(meal.date), 'MMM d')}
                      </span>
                    </div>
                    <h4 className="font-bold text-white truncate">{meal.name}</h4>
                    <div className="flex flex-wrap gap-2 mt-2">
                      <div className="bg-zinc-950 px-2 py-0.5 rounded-lg border border-zinc-800 text-[10px] font-bold">
                        <span className="text-orange-500 text-xs">{meal.totalCalories}</span> CAL
                      </div>
                      <div className="bg-zinc-950 px-2 py-0.5 rounded-lg border border-zinc-800 text-[10px] font-bold">
                        <span className="text-blue-500 text-xs">{meal.totalProtein}g</span> P
                      </div>
                      <div className="bg-zinc-950 px-2 py-0.5 rounded-lg border border-zinc-800 text-[10px] font-bold">
                        <span className="text-green-500 text-xs">{meal.totalCarbs}g</span> C
                      </div>
                    </div>
                    <div className="mt-3 space-y-1">
                      {meal.items?.map((item: any, i: number) => (
                        <div key={i} className="flex items-center justify-between text-[9px] text-zinc-500 bg-zinc-950/50 px-2 py-1 rounded border border-zinc-800/30">
                          <span className="font-medium truncate flex-1">{item.name}</span>
                          <span className="font-bold text-zinc-400 ml-2">{item.calories} kcal</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-full py-12 text-center bg-zinc-900/50 rounded-3xl border border-zinc-800 p-8">
              <Utensils className="w-8 h-8 text-zinc-800 mx-auto mb-4" />
              <p className="text-zinc-500 text-sm">No meals logged by this client yet.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const MessageTemplatesManager = ({ showToast }: { showToast: (m: string, t?: 'success' | 'error') => void }) => {
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTemplate, setNewTemplate] = useState<{ title: string; content: string; category: MessageTemplate['category'] }>({ title: '', content: '', category: 'motivation' });
  const [editingTemplate, setEditingTemplate] = useState<MessageTemplate | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchMessageTemplates()
      .then((data) => {
        if (!cancelled) setTemplates(data);
      })
      .catch((error) => {
        console.warn('Failed to load messageTemplates:', error);
      });
    return () => { cancelled = true; };
  }, []);

  const handleSaveTemplate = async () => {
    if (!newTemplate.title || !newTemplate.content) return;
    try {
      if (editingTemplate) {
        const updates = sanitizeFirestorePayload({
          ...newTemplate,
          updatedAt: serverTimestamp()
        });
        await updateDoc(doc(db, 'messageTemplates', editingTemplate.id!), updates);
        setTemplates(prev => prev.map(t => t.id === editingTemplate.id ? { ...t, ...newTemplate } : t));
        showToast('Template updated successfully');
      } else {
        const payload = sanitizeFirestorePayload({
          ...newTemplate,
          createdAt: serverTimestamp()
        });
        const ref = await addDoc(collection(db, 'messageTemplates'), payload);
        setTemplates(prev => [{ ...newTemplate, id: ref.id } as MessageTemplate, ...prev]);
        showToast('Template created successfully');
      }
      invalidateCache(CACHE_KEYS.MESSAGE_TEMPLATES);
      setNewTemplate({ title: '', content: '', category: 'motivation' });
      setEditingTemplate(null);
      setShowAddModal(false);
    } catch (e) {
      console.error(e);
      showToast('Error saving template', 'error');
    }
  };

  const deleteTemplate = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'messageTemplates', id));
      setTemplates(prev => prev.filter(t => t.id !== id));
      invalidateCache(CACHE_KEYS.MESSAGE_TEMPLATES);
      showToast('Template deleted');
    } catch (e) {
      console.error(e);
      showToast('Error deleting template', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <h3 className="text-xl font-bold flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-orange-500" />
            Communication Templates
          </h3>
          <p className="text-zinc-500 text-[10px] font-black uppercase tracking-widest">Motivational Assets & Reminders</p>
        </div>
        <button 
          onClick={() => {
            setEditingTemplate(null);
            setNewTemplate({ title: '', content: '', category: 'motivation' });
            setShowAddModal(true);
          }}
          className="px-4 py-2 bg-zinc-950 border border-white/5 rounded-xl text-[10px] font-black uppercase tracking-widest hover:border-orange-500/50 transition-all flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          New Template
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {templates.map(t => (
          <div key={t.id} className="bg-zinc-900 border border-white/5 rounded-[32px] p-6 hover:border-orange-500/30 transition-all group relative overflow-hidden">
            <div className="flex justify-between items-start mb-4">
              <div>
                <span className={cn(
                  "text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded border mb-2 inline-block",
                  t.category === 'motivation' ? "bg-orange-500/10 text-orange-500 border-orange-500/20" :
                  t.category === 'reminder' ? "bg-blue-500/10 text-blue-500 border-blue-500/20" :
                  "bg-zinc-800 text-zinc-500 border-white/5"
                )}>
                  {t.category}
                </span>
                <h4 className="font-black text-lg text-white group-hover:text-orange-500 transition-colors uppercase italic">{t.title}</h4>
              </div>
              <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-all">
                <button 
                  onClick={() => {
                    setEditingTemplate(t);
                    setNewTemplate({ title: t.title, content: t.content, category: t.category });
                    setShowAddModal(true);
                  }}
                  className="p-2 text-zinc-500 hover:text-white transition-colors"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button 
                  onClick={() => deleteTemplate(t.id!)}
                  className="p-2 text-zinc-500 hover:text-red-500 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            <p className="text-zinc-400 text-sm line-clamp-3 italic">"{t.content}"</p>
          </div>
        ))}
        {templates.length === 0 && (
          <div className="col-span-full py-12 text-center bg-zinc-950/50 border border-dashed border-zinc-800 rounded-3xl">
            <MessageSquare className="w-8 h-8 text-zinc-800 mx-auto mb-4" />
            <p className="text-zinc-500 text-sm italic font-medium">No templates found in your arsenal.</p>
          </div>
        )}
      </div>

      <AnimatePresence>
        {showAddModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAddModal(false)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-lg bg-zinc-900 border border-zinc-800 rounded-[40px] p-8 space-y-6"
            >
              <h3 className="text-3xl font-black uppercase italic tracking-tighter text-orange-500">
                {editingTemplate ? 'Refine Template' : 'Forging Template'}
              </h3>
              
              <div className="space-y-4">
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Internal Title</label>
                  <input 
                    value={newTemplate.title}
                    onChange={e => setNewTemplate({...newTemplate, title: e.target.value})}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500/50"
                    placeholder="e.g. Post-Workout Encouragement"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Template Category</label>
                  <div className="flex gap-2">
                    {['motivation', 'reminder', 'general'].map(cat => (
                      <button
                        key={cat}
                        onClick={() => setNewTemplate({...newTemplate, category: cat as any})}
                        className={cn(
                          "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                          newTemplate.category === cat ? "bg-orange-500 text-white" : "bg-black text-zinc-500 border border-white/5 hover:border-zinc-700"
                        )}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Message Content</label>
                  <textarea 
                    value={newTemplate.content}
                    onChange={e => setNewTemplate({...newTemplate, content: e.target.value})}
                    rows={5}
                    className="w-full bg-black border border-white/5 rounded-2xl px-6 py-4 focus:outline-none focus:border-orange-500/50 resize-none"
                    placeholder="Enter your polished message template here..."
                  />
                  <p className="mt-2 text-[9px] text-zinc-600 font-bold uppercase tracking-widest flex items-center gap-2">
                    <Sparkles className="w-3 h-3" />
                    Pro tip: Make it personal and high-energy.
                  </p>
                </div>
              </div>
              
              <button 
                onClick={handleSaveTemplate}
                className="w-full py-5 bg-orange-600 text-white font-black uppercase tracking-widest rounded-2xl hover:scale-[1.02] transition-all shadow-2xl shadow-orange-500/20"
              >
                {editingTemplate ? 'Update Asset' : 'Activate Template'}
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

const IntegrationSection = ({ showToast }: { showToast: (m: string) => void }) => {
  const syncUrl = `${window.location.origin}/api/external/import-protocol`;
  const apiKey = 'NIK_PROTOCOL_SYNC_v1';
  
  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    showToast('Copied to clipboard');
  };

  const curlExample = `curl -X POST "${syncUrl}" \\
  -H "X-Api-Key: ${apiKey}" \\
  -F "file=@/path/to/protocol.pdf" \\
  -F "clientName=John Doe"`;

  return (
    <div className="mt-8 space-y-6">
      <div className="bg-zinc-900 border border-white/5 rounded-[40px] p-8 md:p-12">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
          <div className="space-y-2">
            <h3 className="text-3xl font-black uppercase italic tracking-tighter text-orange-500 flex items-center gap-3">
              <Zap className="w-8 h-8" />
              External Sync API
            </h3>
            <p className="text-zinc-500 text-sm max-w-xl">
              Connect your other apps directly to Nik's Master Vault. Use this endpoint to automatically synchronize nutrition protocols generated elsewhere.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="space-y-6">
            <div className="bg-black/40 border border-white/5 rounded-3xl p-6 space-y-4">
              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Sync Endpoint</label>
                <div className="flex items-center gap-2">
                  <div className="flex-1 bg-black border border-white/10 rounded-xl px-4 py-3 text-xs font-mono text-orange-500 truncate">
                    {syncUrl}
                  </div>
                  <button 
                    onClick={() => copyToClipboard(syncUrl)}
                    className="p-3 bg-zinc-900 border border-white/5 rounded-xl text-zinc-400 hover:text-white hover:border-orange-500/50 transition-all"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">X-Api-Key</label>
                <div className="flex items-center gap-2">
                  <div className="flex-1 bg-black border border-white/10 rounded-xl px-4 py-3 text-xs font-mono text-orange-500">
                    {apiKey}
                  </div>
                  <button 
                    onClick={() => copyToClipboard(apiKey)}
                    className="p-3 bg-zinc-900 border border-white/5 rounded-xl text-zinc-400 hover:text-white hover:border-orange-500/50 transition-all"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            <div className="bg-orange-500/5 border border-orange-500/10 rounded-3xl p-6">
              <h4 className="text-xs font-black uppercase tracking-widest text-orange-500 mb-3 flex items-center gap-2">
                <Shield className="w-4 h-4" />
                Integration Status
              </h4>
              <p className="text-xs text-zinc-400 leading-relaxed italic">
                "Nik, this API allows your other PDF-generating app to push protocols directly into this system. Gemini will automatically extract the data upon arrival."
              </p>
            </div>
          </div>

          <div className="bg-black/60 rounded-3xl p-6 space-y-4 border border-white/5">
            <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2 block">Quick Setup (cURL Example)</label>
            <div className="bg-black rounded-xl p-4 font-mono text-[10px] text-zinc-400 leading-relaxed overflow-x-auto whitespace-pre">
              {curlExample}
            </div>
            <p className="text-[10px] text-zinc-500">
              Note: The <code className="text-orange-500">clientId</code> is optional. If excluded, the plan will be saved as a Master Protocol in your Vault.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};




