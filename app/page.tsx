'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, Bell, BellOff, CalendarDays, Check,
  CheckCheck, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Clock3, Heart, Lightbulb,
  LogOut, Menu, MessageCircle, Plus, Send, Settings2, Shield,
  Pencil, Sparkles, Trash2, UserRound, X,
} from 'lucide-react';
import { CATEGORIES, type Category, type ChatMessage, type Idea, type Plan, type ResearchMode, type Suggestion, type Workspace } from '@/lib/domain';
import { AuthTabs } from './auth-tabs';
import { AvailabilityCalendar } from './availability-calendar';
import { isSafeExternalUrl, MessageContent } from './message-content';
import { PartnerInvite } from './partner-invite';
import { PartnerPresence } from './partner-presence';
import { DateCards } from './date-cards';
import { canFinalizePlanReply } from '@/lib/planning';
import { normalizeIdeaTitle } from '@/lib/idea-title';
import { DAILY_SUGGESTION_HISTORY_DAYS, recentDailySuggestions, suggestionDay } from '@/lib/daily-suggestions';
import { addDays } from '@/lib/rules';
import { PLANNING_PREFERENCE_KEYS, PLANNING_PREFERENCE_LABELS } from '@/lib/planning-preferences';
import { DateRangeFields, PlanSizeLabel, PlanTimingFields } from './plan-timing-fields';
import { getDateSizeOptions, normalizeDateScale, type DateScale } from '@/lib/date-scale';

type Tab = 'suggestions' | 'ideas' | 'chat' | 'decisions' | 'availability';
const NAV: { id: Tab; label: string; icon: typeof Sparkles }[] = [
  { id: 'suggestions', label: 'Suggestions', icon: Sparkles },
  { id: 'ideas', label: 'Ideas', icon: Lightbulb },
  { id: 'chat', label: 'AI Chat', icon: MessageCircle },
  { id: 'decisions', label: 'Decisions', icon: CheckCheck },
  { id: 'availability', label: 'Availability', icon: CalendarDays },
];
const demoSeed: Workspace = {
  mode: 'demo', viewerId: 'demo-you', today: suggestionDay(),
  members: [
    { id: 'demo-you', name: 'You', knownThrough: null, availableDates: [] },
    { id: 'demo-partner', name: 'Your partner', knownThrough: null, availableDates: [] },
  ],
  ideas: [
    { id: 'demo-idea-1', title: 'Paint pottery together', notes: 'Find a small studio and make each other a mug.', category: 'Culture', leadDays: 3, durationDays: 1, months: [], createdAt: new Date().toISOString() },
    { id: 'demo-idea-2', title: 'A ramen night at home', notes: 'Try making our own noodles for the first time.', category: 'At home', leadDays: 1, durationDays: 1, months: [], createdAt: new Date().toISOString() },
    { id: 'demo-idea-3', title: 'A sunset walk by the sea', notes: '', category: 'Outdoors', leadDays: 0, durationDays: 1, months: [], createdAt: new Date().toISOString() },
  ],
  plans: [{ id: 'demo-plan-1', title: 'Museum and coffee', notes: 'See the exhibition, then find a cosy café nearby.', date: null, done: false, createdAt: new Date().toISOString() }],
  chatThreads: [{ id: 'demo-chat-1', title: 'Chat 1', createdAt: new Date().toISOString() }],
  dateMemory: [],
  messages: [
    { chatId: 'demo-chat-1', id: 'demo-msg-1', role: 'assistant', content: 'Hello! We can talk through something you would both enjoy. Preview replies are examples; I cannot search the web here.', planId: null, createdAt: new Date().toISOString() },
  ],
  suggestion: { id: 'demo-suggestion-1', title: 'Try a little pottery studio', detail: 'Paint mugs for each other, then celebrate your new masterpieces at a favourite café.', ideaId: 'demo-idea-1', date: null, origin: 'saved' },
  previousSuggestions: [],
  availabilityNeedsUpdate: false, pushPublicKey: null,
};

const categoryFor = (text: string): Category => {
  const t = text.toLocaleLowerCase('en-GB');
  if (/food|coffee|cafe|café|restaurant|ramen|dessert|picnic|brunch|pizza|yemek|kahve|restoran|tatlı/.test(t)) return 'Food';
  if (/walk|seaside|beach|park|nature|camp|cycling|hike|yürüyüş|sahil|doğa|kamp|bisiklet/.test(t)) return 'Outdoors';
  if (/museum|exhibition|theatre|concert|pottery|gallery|cinema|müze|sergi|tiyatro|konser|seramik|galeri|sinema/.test(t)) return 'Culture';
  if (/game|bowling|escape room|entertainment|dance|oyun|kaçış|eğlence|dans/.test(t)) return 'Entertainment';
  if (/trip|travel|city break|train|gezi|seyahat|şehir|tren/.test(t)) return 'Travel';
  if (/at home|home|film|cook|board game|evde|yemek yap|masa oyunu/.test(t)) return 'At home';
  return 'Other';
};

const oldCategoryMap: Record<string, Category> = {
  Evde: 'At home', Yemek: 'Food', 'Açık hava': 'Outdoors', Kültür: 'Culture', Eğlence: 'Entertainment', Gezi: 'Travel', 'Diğer': 'Other',
};

const nextDemoSuggestion = (workspace: Workspace, omitIds: string[] = []): Suggestion | null => {
  const idea = workspace.ideas.find(item => !omitIds.includes(item.id) && !workspace.plans.some(plan => !plan.done && plan.ideaId === item.id));
  return idea ? { id: crypto.randomUUID(), title: idea.title, detail: idea.notes || `Make a plan around this ${idea.category.toLocaleLowerCase('en-GB')} idea.`, ideaId: idea.id, date: null, origin: 'saved', publishedOn: workspace.today } : null;
};

const normalizedTitle = (title: string) => title.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-GB');

const formatModel = (model: string) => {
  const known: Record<string, string> = { 'gpt-6-luna': 'GPT-6 Luna', 'gpt-6.1-terra': 'GPT-6.1 Terra' };
  return known[model.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '')] ?? model;
};

const prettyDate = (d: string | null) => d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', weekday: 'long' }) : '';
const prettyDateRange = (d: string | null, days = 1) => {
  if (!d) return '';
  if (days <= 1) return prettyDate(d);
  const end = addDays(d, days - 1);
  return `${new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}–${new Date(`${end}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`;
};

function demoWorkspace(): Workspace {
  try {
    const saved = localStorage.getItem('date-organiser-demo-v1') ?? localStorage.getItem('birlikte-demo-v1');
    if (saved) {
      const parsed = JSON.parse(saved) as Workspace;
      const seededIdeas: Record<string, { title: string; notes: string; category: string }> = {
        'demo-idea-1': { title: 'Birlikte seramik boyamak', notes: 'Küçük bir atölye bulup kendi kupalarımızı yapalım.', category: 'Kültür' },
        'demo-idea-2': { title: 'Evde ramen gecesi', notes: 'İlk kez kendi eriştemizi deneyebiliriz.', category: 'Yemek' },
        'demo-idea-3': { title: 'Gün batımında sahil yürüyüşü', notes: '', category: 'Açık hava' },
      };
      const legacyAssistant = 'Merhaba! Birlikte ne yapmak istediğinizi konuşabiliriz. Demo modunda yanıtlarım örnektir; canlı araştırma yapmıyorum.';
      const legacySuggestion = 'Küçük bir seramik atölyesine uğrayın';
      const migrated: Workspace = {
        ...demoSeed, ...parsed, mode: 'demo', today: suggestionDay(),
        members: (parsed.members ?? demoSeed.members).map(m => ({ ...m, name: m.id === 'demo-you' ? 'You' : m.id === 'demo-partner' ? 'Your partner' : m.name })),
        ideas: (parsed.ideas ?? demoSeed.ideas).map(i => {
          const builtin = seededIdeas[i.id];
          const sameSeed = builtin && i.title === builtin.title && i.notes === builtin.notes;
          const seedCategoryUnchanged = sameSeed && i.category === builtin.category;
          const fresh = demoSeed.ideas.find(seed => seed.id === i.id);
          return { ...i, ...(sameSeed && fresh ? { title: fresh.title, notes: fresh.notes } : {}), category: seedCategoryUnchanged && fresh ? fresh.category : oldCategoryMap[String(i.category)] ?? i.category };
        }),
        plans: (parsed.plans ?? demoSeed.plans).map(p => p.id === 'demo-plan-1' && p.title === 'Müze ve kahve molası' ? { ...p, title: demoSeed.plans[0].title, ...(p.notes === 'Önce sergiyi gezip sonra yakınlarda kahve içelim.' ? { notes: demoSeed.plans[0].notes } : {}) } : p),
        chatThreads: parsed.chatThreads?.length ? parsed.chatThreads : demoSeed.chatThreads,
        dateMemory: parsed.dateMemory ?? [],
        ideaPreferences: parsed.ideaPreferences ?? [],
        messages: (parsed.messages ?? demoSeed.messages).map(m => ({ ...m, ...(!m.planId && !m.chatId ? { chatId: parsed.chatThreads?.[0]?.id ?? 'demo-chat-1' } : {}), ...(m.id === 'demo-msg-1' && m.content === legacyAssistant ? { content: demoSeed.messages[0].content } : {}) })),
        suggestion: parsed.suggestion?.id === 'demo-suggestion-1' && parsed.suggestion.title === legacySuggestion ? demoSeed.suggestion : parsed.suggestion ?? null,
        previousSuggestions: parsed.previousSuggestions ?? [],
      };
      if (migrated.suggestion && !migrated.suggestion.publishedOn) {
        migrated.suggestion = { ...migrated.suggestion, publishedOn: parsed.today || migrated.today };
      }
      if (migrated.suggestion?.publishedOn !== migrated.today) {
        const history = recentDailySuggestions([...(migrated.suggestion ? [migrated.suggestion] : []), ...(migrated.previousSuggestions ?? [])], migrated.today);
        const seen = history.flatMap(item => item.ideaId ? [item.ideaId] : []);
        const today = nextDemoSuggestion(migrated, seen) ?? nextDemoSuggestion(migrated);
        migrated.previousSuggestions = history;
        migrated.suggestion = today;
      }
      localStorage.setItem('date-organiser-demo-v1', JSON.stringify(migrated));
      return migrated;
    }
  } catch { /* Use the seed when storage is unavailable. */ }
  const today = suggestionDay();
  const seeded = { ...demoSeed, today, suggestion: demoSeed.suggestion ? { ...demoSeed.suggestion, publishedOn: today } : null };
  try { localStorage.setItem('date-organiser-demo-v1', JSON.stringify(seeded)); } catch { /* Storage may be disabled. */ }
  return seeded;
}

export default function Home() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [openAiSetup, setOpenAiSetup] = useState<'owner' | 'partner' | null>(null);
  const [tab, setTab] = useState<Tab>('suggestions');
  const [dateCardsOpen, setDateCardsOpen] = useState(false);
  const [collapsedIdeaCategories, setCollapsedIdeaCategories] = useState<Set<Category>>(() => new Set());
  const [expandedIdeaNotes, setExpandedIdeaNotes] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<{type: string; planId: string | null; chatId: string | null; messageId: string | null} | null>(null);
  const busy = pending !== null;
  const [notice, setNotice] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notificationsOn, setNotificationsOn] = useState(false);
  const [dateOverride, setDateOverride] = useState<{id:string;value:string}|null>(null);
  const [suggestionTiming, setSuggestionTiming] = useState<{id:string;durationDays:number}|null>(null);
  const [newIdea, setNewIdea] = useState('');
  const [generatedIdea, setGeneratedIdea] = useState<{title:string;notes:string;scale?:DateScale;durationDays?:number;model?:string}|null>(null);
  const [ideaDraft, setIdeaDraft] = useState<{id:string;title:string;notes:string;category:Category;scale:DateScale}|null>(null);
  const [deleteIdeaId, setDeleteIdeaId] = useState<string|null>(null);
  const [suggestionDaysAgo, setSuggestionDaysAgo] = useState(0);
  const [newPlan, setNewPlan] = useState(false);
  const [planTitle, setPlanTitle] = useState('');
  const [planDate, setPlanDate] = useState('');
  const [planDuration, setPlanDuration] = useState(1);
  const [planScale, setPlanScale] = useState<DateScale>('small');
  const [planNotes, setPlanNotes] = useState('');
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [viewPlanId, setViewPlanId] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { text: string; decisionMode: boolean; title: string; date: string }>>({});
  const [confirmResetMemory, setConfirmResetMemory] = useState(false);
  const activeChatId = workspace?.chatThreads?.some(thread => thread.id === selectedChatId) ? selectedChatId : workspace?.chatThreads?.[0]?.id ?? null;
  const closeSettings = () => { setConfirmResetMemory(false); setSettingsOpen(false); };
  const draftKey = activePlanId ? `plan:${activePlanId}` : `chat:${activeChatId ?? 'legacy'}`;
  const draft = drafts[draftKey] ?? { text: '', decisionMode: false, title: '', date: '' };
  const { text: messageText, decisionMode, title: decisionTitle, date: decisionDate } = draft;
  const updateDraft = (patch: Partial<typeof draft>) => setDrafts(current => ({ ...current, [draftKey]: { ...current[draftKey] ?? { text: '', decisionMode: false, title: '', date: '' }, ...patch } }));
  const setMessageText = (text: string) => updateDraft({ text });
  const setDecisionMode = (decisionMode: boolean) => {
    if (decisionMode) { setResearchChoiceOpen(false); setResearchMode(null); }
    updateDraft({ decisionMode });
  };
  const setDecisionTitle = (title: string) => updateDraft({ title });
  const setDecisionDate = (date: string) => updateDraft({ date });
  const [researchChoiceOpen, setResearchChoiceOpen] = useState(false);
  const [researchMode, setResearchMode] = useState<ResearchMode | null>(null);
  const [month, setMonth] = useState(() => new Date());
  const [horizon, setHorizon] = useState('');
  const chatEnd = useRef<HTMLDivElement>(null);
  const refreshLock = useRef(false);
  const busyRef = useRef(false);
  const workspaceActionVersion = useRef(0);
  const hasPendingResearch = Boolean(workspace?.researchJobs?.some(job => job.status === 'pending'));
  const activeResearchJob = activePlanId ? workspace?.researchJobs?.find(job => job.planId === activePlanId) : undefined;
  const visibleMessages = (workspace?.messages ?? []).filter(m => activePlanId ? m.planId === activePlanId : !m.planId && (activeChatId ? m.chatId === activeChatId : !m.chatId));
  const latestMessage = visibleMessages.at(-1);
  const hasPlanningPreferences = PLANNING_PREFERENCE_KEYS.some(key => Boolean(workspace?.planningPreferences?.[key]?.trim()));

  useEffect(() => { setDateCardsOpen(false); }, [tab]);

  const load = useCallback(async (initial = false) => {
    if (refreshLock.current || busyRef.current) return;
    refreshLock.current = true;
    const actionVersion = workspaceActionVersion.current;
    try {
      const response = await fetch('/api/workspace', { cache: 'no-store' });
      if (actionVersion !== workspaceActionVersion.current) return;
      if (response.status === 428) {
        const data = await response.json().catch(() => null);
        if (data?.code === 'openai_connection_required') {
          setOpenAiSetup(data.canConnectOpenAi ? 'owner' : 'partner');
          setAuthRequired(false);
          setWorkspace(null);
          return;
        }
      }
      if (response.status === 503) {
        const data = await response.json().catch(() => null);
        if (data?.setupRequired === true) {
          setOpenAiSetup(null);
          setAuthRequired(true);
          setWorkspace(null);
          return;
        }
      }
      if (response.status === 401) { setOpenAiSetup(null); setAuthRequired(true); setWorkspace(null); return; }
      if (!response.ok) throw new Error('Could not load your plans. Please try again.');
      const data = await response.json();
      if (actionVersion !== workspaceActionVersion.current) return;
      setOpenAiSetup(null);
      if (data?.mode === 'demo') {
        setAuthRequired(false);
        const local = typeof window !== 'undefined' ? demoWorkspace() : demoSeed;
        setWorkspace(local);
        setHorizon(local.members.find(m => m.id === local.viewerId)?.knownThrough ?? '');
        return;
      }
      setAuthRequired(false);
      setWorkspace((prior) => {
        if (busyRef.current || actionVersion !== workspaceActionVersion.current) return prior;
        const next = data as Workspace;
        setHorizon(next.members.find(m => m.id === next.viewerId)?.knownThrough ?? '');
        return next;
      });
    } catch (error) {
      if (initial) setNotice(error instanceof Error ? error.message : 'Could not connect. Please try again.');
    } finally { refreshLock.current = false; }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const target = params.get('tab');
    if (target === 'availability' || target === 'suggestions') setTab(target);
    void load(true);
    const onFocus = () => void load();
    const onVisibility = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, hasPendingResearch ? 15000 : 30000);
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    if ('serviceWorker' in navigator && 'PushManager' in window) void navigator.serviceWorker.ready.then(async registration => { setNotificationsOn(Boolean(await registration.pushManager.getSubscription())); }).catch(() => undefined);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onVisibility); window.clearInterval(timer); };
  }, [load, hasPendingResearch]);

  useEffect(() => { if (activeResearchJob?.status === 'pending') { setResearchChoiceOpen(false); setResearchMode(null); } }, [activeResearchJob?.id, activeResearchJob?.status]);
  useEffect(() => { setResearchChoiceOpen(false); setResearchMode(null); }, [activePlanId, activeChatId, tab]);
  useEffect(() => {
    if (activePlanId && workspace && !workspace.plans.some(plan => plan.id === activePlanId)) {
      setActivePlanId(null);
      setResearchChoiceOpen(false);
      setResearchMode(null);
    }
  }, [activePlanId, workspace]);
  useEffect(() => { if (activeChatId && activeChatId !== selectedChatId) setSelectedChatId(activeChatId); }, [activeChatId, selectedChatId]);
  useEffect(() => { setSuggestionDaysAgo(0); setDateOverride(null); }, [workspace?.today, workspace?.viewerId]);
  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    chatEnd.current?.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'end' });
  }, [workspace?.messages.length, tab, pending?.type, activePlanId, activeChatId]);
  const persistDemo = (next: Workspace) => {
    setWorkspace(next);
    try { localStorage.setItem('date-organiser-demo-v1', JSON.stringify(next)); } catch { /* Browser storage may be disabled. */ }
  };

  const browseSuggestionDay = (direction: -1 | 1) => {
    setSuggestionDaysAgo(days => Math.max(0, Math.min(DAILY_SUGGESTION_HISTORY_DAYS, days + direction)));
    setDateOverride(null);
  };

  const action = async (type: string, payload: Record<string, unknown> = {}) => {
    if (!workspace || busyRef.current) return null;
    workspaceActionVersion.current += 1;
    busyRef.current = true; setPending({ type, planId: typeof payload.planId === 'string' ? payload.planId : null, chatId: typeof payload.chatId === 'string' ? payload.chatId : null, messageId: typeof payload.messageId === 'string' ? payload.messageId : null }); setNotice('');
    try {
      if (workspace.mode === 'demo') {
        const now = new Date().toISOString();
        let ideaSaveResult: Workspace['ideaSaveResult'];
        let next: Workspace = { ...workspace, members: workspace.members.map(m => ({ ...m, availableDates: [...m.availableDates] })), ideas: [...workspace.ideas], plans: [...workspace.plans], messages: [...workspace.messages] };
        if (type === 'addIdea') {
          const title = String(payload.text || '').trim(); if (!title) return null;
          if (next.ideas.some(idea => normalizeIdeaTitle(idea.title) === normalizeIdeaTitle(title))) {
            setNotice('That idea is already saved.');
            return null;
          }
          next.ideas.unshift({ id: crypto.randomUUID(), title, notes: String(payload.notes || '').trim(), category: categoryFor(title), leadDays: 1, durationDays: Number(payload.durationDays) || 1, scale: payload.scale as DateScale | undefined, months: [], createdAt: now });
          if (!next.suggestion) next.suggestion = nextDemoSuggestion(next);
        } else if (type === 'generateIdea') {
          const generatedIdea = { title: 'Make a picnic together', notes: 'Choose your favourite snacks and find a relaxing place to share them.' };
          setGeneratedIdea({ ...generatedIdea, scale: 'small', durationDays: 1 });
          return next;
        } else if (type === 'editIdea') next.ideas = next.ideas.map(i => i.id === payload.id ? { ...i, title: String(payload.title).trim(), notes: String(payload.notes ?? '').trim(), category: payload.category as Category, scale: payload.scale as DateScale } : i);
        else if (type === 'deleteIdea' || type === 'removeDateCardIdea') {
          next.ideas = next.ideas.filter(idea => type === 'removeDateCardIdea' ? `demo-card-${idea.id}` !== payload.expectedCardId : idea.id !== payload.id);
        }
        else if (type === 'setDay' || type === 'setDays') {
          const member = next.members.find(m => m.id === next.viewerId)!;
          const dates = new Set(type === 'setDays' ? payload.dates as string[] : [String(payload.date)]);
          member.availableDates = payload.available
            ? [...new Set([...member.availableDates, ...dates])].sort()
            : member.availableDates.filter(date => !dates.has(date));
        } else if (type === 'setHorizon') next.members = next.members.map(m => m.id === next.viewerId ? { ...m, knownThrough: payload.date as string | null } : m);
        else if (type === 'addPlan') next.plans.unshift({ id: crypto.randomUUID(), title: String(payload.title), notes: String(payload.notes || ''), date: payload.date as string | null, durationDays: Number(payload.durationDays) || 1, scale: payload.scale as DateScale | undefined, done: false, createdAt: now });
        else if (type === 'editPlan') next.plans = next.plans.map(p => p.id === payload.id ? { ...p, title: String(payload.title).trim(), notes: String(payload.notes ?? '').trim(), date: payload.date as string | null, durationDays: Number(payload.durationDays) || p.durationDays || 1, scale: payload.scale as DateScale | undefined } : p);
        else if (type === 'deletePlan') next.plans = next.plans.filter(p => p.id !== payload.id);
        else if (type === 'saveChatDecision') {
          const title = String(payload.title).trim();
          const existing = next.plans.find(p => payload.planId ? p.id === payload.planId : !p.done && normalizedTitle(p.title) === normalizedTitle(title));
          if (existing) next.plans = next.plans.map(p => p.id === existing.id ? { ...p, title: payload.planId ? title : p.title, date: (payload.date as string | null) ?? p.date, notes: String(payload.notes || p.notes), scale: payload.scale as DateScale | undefined ?? p.scale, durationDays: Number(payload.durationDays) || p.durationDays || 1 } : p);
          else next.plans.unshift({ id: crypto.randomUUID(), title, notes: String(payload.notes || ''), date: payload.date as string | null, scale: payload.scale as DateScale | undefined, durationDays: Number(payload.durationDays) || 1, done: false, createdAt: now });
        }
        else if (type === 'finishPlanning') {
          const planId = String(payload.planId ?? '');
          const messageId = String(payload.messageId ?? '');
          const message = next.messages.find(item => item.id === messageId && item.planId === planId);
          if (!message || !canFinalizePlanReply(message)) throw new Error('That reply is no longer available to save as the plan.');
          next.plans = next.plans.map(plan => plan.id === planId ? { ...plan, finalizedPlan: { messageId: message.id, content: message.content, ...(message.sources ? { sources: message.sources } : {}), ...(message.model ? { model: message.model } : {}) } } : plan);
        }
        else if (type === 'setPlanDate') next.plans = next.plans.map(p => p.id === payload.id ? { ...p, date: payload.date as string | null } : p);
        else if (type === 'acceptSuggestion') {
          const accepted = payload.suggestion as Suggestion;
          const acceptedDate = Object.prototype.hasOwnProperty.call(payload, 'date') ? payload.date as string | null : accepted.date;
          const existing = next.plans.find(plan => plan.suggestionIds?.includes(accepted.id) || (!plan.done && normalizedTitle(plan.title) === normalizedTitle(accepted.title)));
          const suggestionIds = accepted.publishedOn ? [...new Set([...(existing?.suggestionIds ?? []), accepted.id])] : undefined;
          if (existing) next.plans = next.plans.map(p => p.id === existing.id ? { ...p, notes: p.notes || accepted.detail, date: acceptedDate ?? p.date, scale: payload.scale as DateScale | undefined ?? accepted.scale ?? p.scale, durationDays: Number(payload.durationDays) || accepted.durationDays || p.durationDays || 1, ...(suggestionIds ? { suggestionIds } : {}) } : p);
          else next.plans.unshift({ id: crypto.randomUUID(), title: accepted.title, notes: accepted.detail, date: acceptedDate, scale: payload.scale as DateScale | undefined ?? accepted.scale, durationDays: Number(payload.durationDays) || accepted.durationDays || 1, done: false, createdAt: now, ...(accepted.ideaId ? { ideaId: accepted.ideaId } : {}), ...(suggestionIds ? { suggestionIds } : {}) });
        }
        else if (type === 'saveDateCardIdea') {
          const card = payload.card as import('@/lib/domain').DateCard;
          const existing = next.ideas.find(idea => card.ideaId ? idea.id === card.ideaId : normalizeIdeaTitle(idea.title) === normalizeIdeaTitle(card.title));
          if (existing) {
            ideaSaveResult = 'existing';
            if (!existing.notes?.trim()) {
              next.ideas = next.ideas.map(idea => idea.id === existing.id ? { ...idea, notes: [card.what, card.start].join('\n\n'), updatedAt: now } : idea);
              ideaSaveResult = 'updated';
            }
          } else if (card.ideaId === null) {
          next.ideas.unshift({ id: crypto.randomUUID(), title: card.title, notes: card.what, category: card.category, leadDays: 1, durationDays: card.durationDays ?? 1, scale: card.scale, months: [], createdAt: now });
            ideaSaveResult = 'created';
          } else {
            throw new Error('This idea was removed. Choose another card.');
          }
        } else if (type === 'makeDateCardPlan') {
          const card = payload.card as import('@/lib/domain').DateCard;
          const date = (payload.date as string | null) ?? null;
          const notes = [card.what, card.fit, card.start].filter(Boolean).join('\n\n');
          const existing = next.plans.find(plan => !plan.done && normalizedTitle(plan.title) === normalizedTitle(card.title));
          if (existing) next.plans = next.plans.map(plan => plan.id === existing.id ? { ...plan, notes: plan.notes || notes, date: date ?? plan.date, scale: payload.scale as DateScale | undefined ?? card.scale ?? plan.scale, durationDays: Number(payload.durationDays) || card.durationDays || plan.durationDays || 1 } : plan);
          else next.plans.unshift({ id: crypto.randomUUID(), title: card.title, notes, date, scale: payload.scale as DateScale | undefined ?? card.scale, durationDays: Number(payload.durationDays) || card.durationDays || 1, done: false, createdAt: now, ...(card.ideaId ? { ideaId: card.ideaId } : {}) });
        }
        else if (type === 'completePlan') next.plans = next.plans.map(p => p.id === payload.id ? { ...p, done: true } : p);
        else if (type === 'newChat') {
          const newest = next.chatThreads?.[0];
          if (newest && !next.messages.some(message => message.chatId === newest.id)) return next;
          const thread = { id: crypto.randomUUID(), title: 'New chat', createdAt: now };
          next.chatThreads = [thread, ...(next.chatThreads ?? [])].slice(0, 3);
          const retained = new Set(next.chatThreads.map(item => item.id));
          next.messages = next.messages.filter(message => Boolean(message.planId) || Boolean(message.chatId && retained.has(message.chatId)));
        } else if (type === 'resetMemory') { next.dateMemory = []; next.ideaPreferences = []; }
        else if (type === 'chat') {
          const text = String(payload.text || '');
          const user: ChatMessage = { id: crypto.randomUUID(), role: 'user', authorId: workspace.viewerId, content: text, planId: (payload.planId as string | null) ?? null, ...(!payload.planId && payload.chatId ? { chatId: String(payload.chatId) } : {}), createdAt: now };
          const botText = payload.research ? 'Live research is not available in this preview. In the connected app, you can look for up-to-date sources from this plan chat.' : user.planId ? 'Here is a simple way to shape this plan while you decide the details.\n\n1. Start by agreeing on a day that works for both of you and a comfortable budget.\n2. Choose one main activity, then pick a nearby place to eat or take a break.\n3. Check the opening times and travel before you go.\n\nIf you share your location and preferred date, I can help make the plan more specific.' : 'We can plan that together. Tell me when you have in mind, or what matters most to you both.';
          const bot: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', content: botText, planId: user.planId, ...(user.chatId ? { chatId: user.chatId } : {}), ...(payload.decision ? { decision: payload.decision as ChatMessage['decision'] } : {}), createdAt: now };
          if (user.chatId && !next.messages.some(message => message.chatId === user.chatId && message.role === 'user')) {
            next.chatThreads = next.chatThreads?.map(thread => thread.id === user.chatId ? { ...thread, title: text.slice(0, 60) } : thread);
          }
          next.messages = [...next.messages, user, bot];
        }
        persistDemo(next); return ideaSaveResult ? { ...next, ideaSaveResult } : next;
      }
      const response = await fetch('/api/workspace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: type, ...payload }) });
      const data = await response.json();
      if (response.status === 428 && data?.code === 'openai_connection_required') {
        setOpenAiSetup(data.canConnectOpenAi ? 'owner' : 'partner');
        setWorkspace(null);
        return null;
      }
      if (response.status === 401) { setOpenAiSetup(null); setAuthRequired(true); setWorkspace(null); return null; }
      if (response.status === 409 && type === 'chat' && typeof payload.chatId === 'string') {
        const refreshed = await fetch('/api/workspace', { cache: 'no-store' });
        if (refreshed.ok) {
          const next = await refreshed.json() as Workspace;
          const fallback = next.chatThreads?.[0]?.id;
          if (fallback) {
            const oldKey = `chat:${payload.chatId}`;
            const newKey = `chat:${fallback}`;
            setDrafts(current => {
              const old = current[oldKey];
              if (!old || oldKey === newKey) return current;
              const existing = current[newKey];
              return { ...current, [newKey]: existing?.text ? { ...old, text: `${existing.text}\n\n${old.text}`.trim() } : old };
            });
            setSelectedChatId(fallback);
          }
          setWorkspace(next);
        }
        throw new Error(data.error || 'This chat was removed from your history. Open another chat to continue.');
      }
      if (!response.ok) throw new Error(data.error || 'Could not save that change.');
      if (type === 'generateIdea') {
        if (!data.generatedIdea?.title) throw new Error('No idea was generated. Please try again.');
        setGeneratedIdea(data.generatedIdea);
      }
      if (type === 'cancelResearch') setNotice(data.researchCancelResult === 'finished' ? 'Research has already finished. Its answer will appear shortly.' : 'Research stopped.');
      setWorkspace(data as Workspace); setHorizon((data as Workspace).members.find(m => m.id === (data as Workspace).viewerId)?.knownThrough ?? '');
      if (type === 'addIdea' && data.ideaSaveResult === 'existing') setNotice('That idea is already saved.');
      return data as Workspace;
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save that change.'); return null; }
    finally { busyRef.current = false; setPending(null); }
  };

  const openChat = (planId: string | null = null) => { setActivePlanId(planId); setTab('chat'); setResearchChoiceOpen(false); setResearchMode(null); };
  const submitChat = async () => {
    if (busyRef.current) return;
    const draft = messageText;
    const text = draft.trim();
    if (researchChoiceOpen && !researchMode) { setNotice('Choose a research speed before sending.'); return; }
    if (decisionMode && !decisionTitle.trim()) { setNotice('Give your decision a title.'); return; }
    if (!decisionMode && !text) return;
    if (!decisionMode && researchMode && activeResearchJob?.status === 'pending') { setNotice('Research is already running for this plan.'); return; }
    const result = decisionMode
      ? await action('saveChatDecision', { title: decisionTitle.trim(), date: decisionDate || null, ...(text ? { notes: text } : {}), ...(activePlanId ? { planId: activePlanId } : {}) })
      : await action('chat', { text, ...(activePlanId ? { planId: activePlanId } : activeChatId ? { chatId: activeChatId } : {}), ...(researchChoiceOpen ? { research: true, researchMode } : {}), ...(latestMessage?.planningPreferenceReview ? { preferenceReviewId: latestMessage.id } : {}) });
    if (result) {
      setDrafts(current => { const saved = current[draftKey]; return { ...current, [draftKey]: { text: saved?.text === draft ? '' : saved?.text ?? '', decisionMode: false, title: '', date: '' } }; });
      setResearchChoiceOpen(false);
      setResearchMode(null);
    }
  };

  const retryResearch = async () => {
    if (!activePlanId || !activeResearchJob || activeResearchJob.status !== 'failed' || busyRef.current) return;
    const lastUserIndex = visibleMessages.findLastIndex(message => message.role === 'user');
    const lastUser = visibleMessages[lastUserIndex];
    const originalRequest = lastUser?.planningPreferenceDecision?.use
      ? visibleMessages.slice(0, lastUserIndex).findLast(message => message.planningPreferenceReview)?.planningPreferenceReview?.requestText
      : undefined;
    if (!messageText) setMessageText(originalRequest || lastUser?.content || 'Research current options for this plan.');
    setDecisionMode(false);
    setResearchMode(null);
    setResearchChoiceOpen(true);
  };

  const beginInstall = async () => {
    if (!workspace || !('serviceWorker' in navigator)) { setNotice('This browser does not support notifications.'); return; }
    const key = workspace.pushPublicKey;
    if (!key) { setNotice('Notifications will be available when the app is connected.'); return; }
    try {
      const permission = await Notification.requestPermission(); if (permission !== 'granted') { setNotice('Notification permission was not granted.'); return; }
      const registration = await navigator.serviceWorker.ready;
      const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      const sub = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      const saved = await action('subscribe', { subscription: sub.toJSON() });
      if (saved) setNotificationsOn(true);
    } catch { setNotice('Could not turn on notifications. Check your browser permissions.'); }
  };
  const stopNotifications = async () => {
    try {
      const registration = await navigator.serviceWorker.ready; const sub = await registration.pushManager.getSubscription();
      if (sub) {
        const removed = await action('unsubscribe', { endpoint: sub.endpoint });
        if (!removed) return;
        await sub.unsubscribe();
      }
      setNotificationsOn(false);
    } catch { setNotice('Could not turn off notifications.'); }
  };

  const title = tab === 'suggestions' ? 'Daily suggestions' : tab === 'ideas' ? 'Ideas for the two of you' : tab === 'chat' ? (activePlanId ? 'Let’s talk about this plan' : 'Let’s plan it together') : 'Plans you’ve chosen';
  const partner = workspace?.members.find(m => m.id !== workspace.viewerId);
  const own = workspace?.members.find(m => m.id === workspace.viewerId);
  const ownDates = new Set(own?.availableDates ?? []); const partnerDates = new Set(partner?.availableDates ?? []);
  const plannedDates = useMemo<ReadonlyMap<string, readonly {id:string;title:string}[]>>(() => {
    const dates = new Map<string, {id:string;title:string}[]>();
    for (const plan of workspace?.plans ?? []) {
      const duration = plan.durationDays ?? workspace?.ideas.find(idea => idea.id === plan.ideaId)?.durationDays ?? 1;
      if (plan.date) for (let offset = 0; offset < duration; offset++) {
        const date = addDays(plan.date, offset);
        dates.set(date, [...(dates.get(date) ?? []), {id:plan.id,title:plan.title}]);
      }
    }
    return dates;
  }, [workspace?.plans, workspace?.ideas]);
  const plansSorted = useMemo(() => [...(workspace?.plans ?? [])].sort((a,b) => Number(a.done)-Number(b.done) || (a.date ?? '9999').localeCompare(b.date ?? '9999')), [workspace?.plans]);
  const viewedPlan = viewPlanId ? workspace?.plans.find(plan => plan.id === viewPlanId && plan.finalizedPlan) : undefined;

  if (authRequired) return <LoginScreen onSuccess={() => { setAuthRequired(false); void load(true); }} />;
  if (openAiSetup) return <main className="login-shell setup-shell">
    <section className="setup-card">
      <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
      <h1 className="setup-heading">{openAiSetup === 'owner' ? 'Connect OpenAI to continue.' : 'Your space is waiting for OpenAI.'}</h1>
      {openAiSetup === 'owner'
        ? <><p className="setup-lead">Finish the required OpenAI connection in Setup to open your shared space.</p>
          <a className="primary-button setup-primary" href="/setup">Finish OpenAI setup</a>
          <p className="login-foot"><a href="/setup/guide/openai">OpenAI setup and billing guide</a></p></>
        : <p className="setup-lead">Your space owner needs to connect OpenAI once for both of you. This page will update when the connection is ready.</p>}
      <button className="logout-button" type="button" onClick={async () => {
        await fetch('/api/auth', { method: 'DELETE' });
        setOpenAiSetup(null);
        setAuthRequired(true);
      }}>Sign out</button>
    </section>
  </main>;
  if (!workspace) return <main className="loading-screen"><div className="brand-mark">d.</div>{notice ? <><p role="alert">{notice}</p><button className="secondary-button" onClick={() => { setNotice(''); void load(true); }}>Try again</button></> : <p role="status"><span className="loading-spinner" aria-hidden="true"/> Opening your Date Organiser…</p>}</main>;

  const selectedSuggestionDay = addDays(workspace.today, -suggestionDaysAgo);
  const latestSuggestion = workspace.suggestion;
  const suggestion = latestSuggestion?.publishedOn === selectedSuggestionDay ? latestSuggestion
    : (workspace.previousSuggestions ?? []).find(item => item.publishedOn === selectedSuggestionDay) ?? null;
  const suggestionIdea = suggestion?.ideaId ? workspace.ideas.find(idea => idea.id === suggestion.ideaId) : undefined;
  const savedSuggestion = suggestion && workspace.plans.find(plan => plan.suggestionIds?.includes(suggestion.id));
  const suggestionDate = suggestion ? (dateOverride?.id === suggestion.id ? dateOverride.value : suggestion.date ?? '') : '';
  const suggestionScale = suggestion ? normalizeDateScale(suggestion.title, suggestionIdea?.notes ?? suggestion.detail, suggestion.scale ?? suggestionIdea?.scale) ?? 'small' : 'small';
  const suggestionDuration = suggestion ? (suggestionTiming?.id === suggestion.id ? suggestionTiming.durationDays : suggestion.durationDays ?? 1) : 1;
  const suggestionDayLabel = suggestionDaysAgo === 0 ? 'Today' : suggestionDaysAgo === 1 ? 'Yesterday'
    : new Date(`${selectedSuggestionDay}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return <main className="app-shell">
    <header className="topbar">
      <button className="brand" onClick={() => { setDateCardsOpen(false); setTab('suggestions'); }} aria-label="Go to suggestions"><span className="brand-mark">d.</span><span>Date Organiser</span></button>
      <div className="topbar-right">
        {workspace.mode === 'demo' && <span className="demo-pill"><span />Preview</span>}
        {workspace.mode === 'live' && workspace.members.some(member => member.id !== workspace.viewerId) && <PartnerPresence key={workspace.viewerId} />}
        <button className="icon-button" aria-label="Settings and privacy" onClick={() => setSettingsOpen(true)}><Settings2 size={19}/></button>
      </div>
    </header>

    <div className={tab === 'suggestions' ? 'daily-suggestion-transition' : undefined} hidden={tab === 'suggestions' && dateCardsOpen}>
    {tab !== 'availability' && !(tab === 'suggestions' && dateCardsOpen) && <div className="page-heading"><div><h1>{title}</h1><p>{tab === 'suggestions' ? 'One recommendation a day, based on your ideas and shared calendar.' : tab === 'ideas' ? 'Every good plan starts somewhere.' : tab === 'chat' ? 'Explore ideas and make the decision together.' : 'The plans you’ve talked through and chosen.'}</p></div>{workspace.availabilityNeedsUpdate && <button className="update-chip" onClick={() => setTab('availability')}><Clock3 size={14}/>Update availability</button>}</div>}
    {notice && !(tab === 'suggestions' && dateCardsOpen) && <div role="status" className="notice"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss message"><X size={16}/></button></div>}
    {workspace.mode === 'demo' && !(tab === 'suggestions' && dateCardsOpen) && <div className="demo-note"><Sparkles size={14}/><span>Preview · Saved in this browser. Research and calendar sync are off. <a href="/setup">Set up your own space</a></span></div>}

    {tab === 'suggestions' && !dateCardsOpen && <section className="content-section">
      {suggestion ? <article className="suggestion-card">
        <div className="suggestion-head"><span className="suggestion-kicker"><Sparkles size={15}/> Daily recommendation</span></div>
        <h2>{suggestion.title}</h2><p className="suggestion-detail">{suggestion.detail}</p>
        {suggestion.origin === 'saved' && <div className="suggestion-attribution"><div className="idea-source"><Heart size={14} aria-hidden="true"/> From your ideas</div><PlanSizeLabel title={suggestion.title} notes={suggestionIdea?.notes ?? suggestion.detail} scale={suggestionScale} className="plan-size-label"/></div>}
        {suggestion.origin === 'inspired' && <div className="suggestion-attribution"><div className="idea-source idea-source-ai"><Sparkles size={14} aria-hidden="true"/> {suggestion.model ? `Generated by ${formatModel(suggestion.model)}` : 'AI-generated idea'}</div><PlanSizeLabel title={suggestion.title} notes={suggestion.detail} scale={suggestionScale} className="plan-size-label"/></div>}
        <div className="suggestion-actions">
          {savedSuggestion ? <button className="primary-button" onClick={() => setTab('decisions')}><Check size={17}/>Saved to Decisions</button> : <>
          <div className="suggestion-date-choice">
            <span className="suggestion-date-label">{suggestionDate && suggestionDuration > 1 ? 'Suggested dates' : suggestionDate ? 'Suggested day' : 'Choose a day'}</span>
            {(suggestion?.durationDays ?? 1) > 1 ? <DateRangeFields date={suggestionDate} durationDays={suggestionDuration} minDate={workspace.today} className="suggestion-range-fields" onDateChange={value=>setDateOverride({id:suggestion.id,value})} onDurationChange={days=>{setSuggestionTiming({id:suggestion.id,durationDays:days});setDateOverride({id:suggestion.id,value:suggestionDate});}} /> :
            <div className="suggestion-date-field"><span>{suggestionDate ? prettyDateRange(suggestionDate, suggestionDuration) : 'Choose a date'}</span><input id="daily-suggestion-date" type="date" min={workspace.today} value={suggestionDate} aria-label="Choose a day for this suggestion" onInput={event => setDateOverride({id:suggestion.id,value:event.currentTarget.value})}/></div>
            }
            <button type="button" className="suggestion-open-date" onClick={() => setDateOverride({id:suggestion.id,value:''})}>Leave date open</button>
          </div>
          <button className="primary-button" disabled={busy} onClick={() => void action('acceptSuggestion', { suggestion, date: suggestionDate || null, automaticDate: Boolean(suggestionDate) && dateOverride?.id !== suggestion.id, scale: suggestionScale, durationDays: suggestionDuration }).then(result => { if (result) { setDateOverride(null); setTab('decisions'); } })}><Check size={17}/>We’ve decided</button>
          </>}
        </div>
      </article> : <div className="empty-suggestion"><div className="empty-orbit"><CalendarDays size={25}/></div><h2>{suggestionDaysAgo ? 'No recommendation that day' : 'No recommendation yet'}</h2>{suggestionDaysAgo === 0 && <p>Daily recommendations come from your saved ideas.</p>}</div>}
      <nav className="suggestion-browser" aria-label="Previous days">
        <button type="button" disabled={suggestionDaysAgo >= DAILY_SUGGESTION_HISTORY_DAYS} onClick={() => browseSuggestionDay(1)}><ChevronLeft size={14}/>Previous day</button>
        <time dateTime={selectedSuggestionDay} aria-live="polite">{suggestionDayLabel}</time>
        <button type="button" disabled={suggestionDaysAgo === 0} onClick={() => browseSuggestionDay(-1)}>Next day<ChevronRight size={14}/></button>
      </nav>
    </section>}
    </div>

    <DateCards workspace={workspace} active={tab === 'suggestions'} open={dateCardsOpen} busy={busy} actionError={notice} onOpenChange={setDateCardsOpen} onAction={action} onRefresh={load} onDecisions={() => { setDateCardsOpen(false); setTab('decisions'); }} />

    {tab === 'ideas' && <section className="content-section">
      <form className="idea-input-row" onSubmit={e => { e.preventDefault(); if (newIdea.trim()) { const draft = newIdea; void action('addIdea', { text: draft.trim() }).then(r=>{ if(r && r.ideaSaveResult !== 'existing') setNewIdea(current => current === draft ? '' : current); }); } }}><span className="input-icon"><Plus size={18}/></span><input aria-label="Add an idea" value={newIdea} onChange={e=>setNewIdea(e.target.value)} placeholder="What would you like to do?" maxLength={500}/><button className="primary-button" disabled={!newIdea.trim() || busy}>{pending?.type === 'addIdea' ? <><span className="loading-spinner" aria-hidden="true"/>Adding…</> : <>Add <ArrowUpRight size={15}/></>}</button></form>{pending?.type === 'addIdea' && <p className="operation-status" role="status">Adding your idea…</p>}
      <button type="button" className="secondary-button generate-idea-button" disabled={busy} onClick={()=>void action('generateIdea')}>{pending?.type === 'generateIdea' ? <><span className="loading-spinner" aria-hidden="true"/>Generating…</> : <><Sparkles size={15}/>Generate an idea</>}</button>
      {pending?.type === 'generateIdea' && <p className="operation-status" role="status">Generating an idea…</p>}
      {workspace.ideas.length === 0 ? <div className="empty-card"><Lightbulb size={23}/><h2>Add your first idea</h2><p>A coffee date, a little day trip or a quiet night in…</p></div> : <div className="idea-groups">{CATEGORIES.map(category => {
        const ideas = workspace.ideas.filter(i=>i.category===category); if (!ideas.length) return null;
        const collapsed = collapsedIdeaCategories.has(category);
        const groupId = `idea-category-${encodeURIComponent(category).replace(/%/g, '-')}`;
        return <section className="idea-group" key={category}><h2><button type="button" className="idea-group-toggle" aria-expanded={!collapsed} aria-controls={groupId} onClick={()=>setCollapsedIdeaCategories(current=>{const next=new Set(current);if(next.has(category))next.delete(category);else next.add(category);return next;})}><span className="idea-group-title">{category}</span><span className="idea-group-count">{ideas.length}</span><ChevronDown className="idea-group-chevron" size={15} aria-hidden="true"/></button></h2><div id={groupId} hidden={collapsed}>{ideas.map(idea=><article className="idea-row" key={idea.id}><div className="idea-symbol"><Heart size={16}/></div>{ideaDraft?.id===idea.id ? <form className="idea-edit-form" onSubmit={e=>{e.preventDefault();if(!ideaDraft.title.trim())return;void action('editIdea',{id:idea.id,title:ideaDraft.title.trim(),notes:ideaDraft.notes.trim(),category:ideaDraft.category,scale:ideaDraft.scale}).then(r=>{if(r)setIdeaDraft(null);});}}><input aria-label="Idea title" autoFocus maxLength={2000} value={ideaDraft.title} onChange={e=>setIdeaDraft({...ideaDraft,title:e.target.value})}/><textarea aria-label="Idea notes" rows={2} maxLength={4000} placeholder="Notes (optional)" value={ideaDraft.notes} onChange={e=>setIdeaDraft({...ideaDraft,notes:e.target.value})}/><div className="idea-edit-actions"><select aria-label="Idea category" value={ideaDraft.category} onChange={e=>setIdeaDraft({...ideaDraft,category:e.target.value as Category})}>{CATEGORIES.map(c=><option key={c}>{c}</option>)}</select>{getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale).length===1?<span className="idea-size-readonly">Plan size: {getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale)[0][0].toLocaleUpperCase()+getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale)[0].slice(1)}</span>:<select aria-label="Idea scale" value={getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale).includes(ideaDraft.scale)?ideaDraft.scale:getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale)[0]} onChange={e=>setIdeaDraft({...ideaDraft,scale:e.target.value as DateScale})}>{getDateSizeOptions(ideaDraft.title,ideaDraft.notes,ideaDraft.scale).map(size=><option key={size} value={size}>{size[0].toLocaleUpperCase()+size.slice(1)}</option>)}</select>}<button className="secondary-button small" type="button" onClick={()=>setIdeaDraft(null)}>Cancel</button><button className="primary-button" disabled={busy||!ideaDraft.title.trim()}><Check size={14}/>Save</button></div></form> : <><div className="idea-copy"><h3>{idea.title}</h3><PlanSizeLabel title={idea.title} notes={idea.notes} scale={idea.scale} className="idea-plan-size"/>{idea.notes && <><p className={expandedIdeaNotes.has(idea.id) ? 'idea-notes-expanded' : 'idea-notes-preview'}>{idea.notes}</p><button type="button" className="idea-notes-toggle" aria-expanded={expandedIdeaNotes.has(idea.id)} onClick={()=>setExpandedIdeaNotes(current=>{const next=new Set(current);if(next.has(idea.id))next.delete(idea.id);else next.add(idea.id);return next;})}>{expandedIdeaNotes.has(idea.id) ? 'Show less' : 'Show more'}</button></>}</div><span className="category-chip idea-category-label">{idea.category}</span><div className="idea-tools"><button className="idea-tool-button" aria-label={`Edit ${idea.title}`} onClick={()=>{setDeleteIdeaId(null);setIdeaDraft({id:idea.id,title:idea.title,notes:idea.notes,category:idea.category,scale:idea.scale ?? getDateSizeOptions(idea.title,idea.notes)[0]});}}><Pencil size={15}/></button><button className="idea-tool-button idea-delete-button" aria-label={`Delete ${idea.title}`} onClick={()=>{setIdeaDraft(null);setDeleteIdeaId(deleteIdeaId===idea.id?null:idea.id);}}><Trash2 size={15}/></button></div></>}{deleteIdeaId===idea.id&&<div className="idea-delete-confirm" role="group" aria-label={`Confirm deleting ${idea.title}`}><span>Delete “{idea.title}”?</span><button className="secondary-button small" onClick={()=>setDeleteIdeaId(null)}>Keep</button><button className="delete-confirm-button" disabled={busy} onClick={()=>void action('deleteIdea',{id:idea.id}).then(r=>{if(r)setDeleteIdeaId(null);})}>Delete</button></div>}</article>)}</div></section>;
      })}</div>}
      <p className="helper-copy"><Sparkles size={14}/> Ideas are grouped by category. Edit a title, note or category, or remove an idea.</p>
    </section>}

    {tab === 'chat' && <section className="content-section chat-section">
      {!activePlanId && <div className="chat-history"><div className="chat-history-controls"><label htmlFor="chat-selector">Conversation</label><select id="chat-selector" value={activeChatId ?? ''} onChange={e=>setSelectedChatId(e.target.value || null)}>{(workspace.chatThreads ?? []).length ? workspace.chatThreads!.map((thread, index)=><option key={thread.id} value={thread.id}>{index === 0 ? 'Latest' : `Previous ${index}`} · {thread.title || 'New chat'}</option>) : <option value="">Current chat</option>}</select><button type="button" className="secondary-button" disabled={busy} onClick={()=>void action('newChat').then(next=>{if(next?.chatThreads?.[0]) setSelectedChatId(next.chatThreads[0].id);})}><Plus size={15}/>New chat</button></div><p>Keep up to 3 general chats. Starting another removes the oldest.</p></div>}
      {activePlanId && <div className="context-banner"><span><CalendarDays size={16}/> {workspace.plans.find(p=>p.id===activePlanId)?.title ?? 'Plan'}</span><button onClick={()=>setActivePlanId(null)}>General chat <X size={14}/></button></div>}
      {activeResearchJob?.status === 'pending' && <div className="research-status research-pending" role="status"><span className="research-indicator" aria-hidden="true"/><p><strong>{activeResearchJob.providerStatus === 'queued' ? 'Research queued' : activeResearchJob.providerStatus === 'in_progress' ? 'Research in progress' : 'Research pending'}</strong><span>You can leave and come back. We’ll add the answer and sources here when it’s ready.</span>{(activeResearchJob.model || activeResearchJob.reasoningEffort || activeResearchJob.serviceTier) && <span>Requested / reported · {[activeResearchJob.model && `Model: ${activeResearchJob.model}`, activeResearchJob.reasoningEffort && `Reasoning: ${activeResearchJob.reasoningEffort}`, activeResearchJob.serviceTier && `Tier: ${{default: 'Standard', flex: 'Flex', priority: 'Fast'}[activeResearchJob.serviceTier as 'default' | 'flex' | 'priority'] ?? activeResearchJob.serviceTier}`].filter(Boolean).join(' · ')}</span>}</p><button type="button" className="secondary-button small" disabled={busy || !activeResearchJob.canCancel} onClick={()=>void action('cancelResearch', { jobId: activeResearchJob.id })}>Stop research</button></div>}
      {activeResearchJob?.status === 'failed' && <div className="research-status research-failed" role="status"><p><strong>Research didn’t finish</strong><span>Try again to search current options for this plan.</span></p><button type="button" className="secondary-button small" onClick={()=>void retryResearch()} disabled={busy}><Sparkles size={14}/>Retry research</button></div>}
      <div className="chat-thread" aria-live="polite">{visibleMessages.map(message=><ChatBubble key={message.id} message={message} members={workspace.members} viewerId={workspace.viewerId} decisionSaved={Boolean(message.decision && workspace.plans.some(p=>normalizedTitle(p.title)===normalizedTitle(message.decision!.title)&&p.date===message.decision!.date))} finalized={Boolean(activePlanId && workspace.plans.find(p=>p.id===activePlanId)?.finalizedPlan?.messageId===message.id)} hasSavedPlan={Boolean(activePlanId && workspace.plans.find(p=>p.id===activePlanId)?.finalizedPlan)} canFinalize={Boolean(activePlanId && canFinalizePlanReply(message))} savingPlan={pending?.type === 'finishPlanning' && pending.messageId === message.id} preferenceReviewLatest={message.id===latestMessage?.id} busy={busy} onPlanningPreferenceResponse={response=>void action('chat',{text:response,preferenceReviewId:message.id,...(message.planId?{planId:message.planId}:message.chatId?{chatId:message.chatId}:{})})} onFinishPlan={()=>void action('finishPlanning',{planId:activePlanId,messageId:message.id})} onSaveDecision={d=>void action('saveChatDecision',{title:d.title,date:d.date,scale:d.scale,durationDays:d.durationDays,...(d.notes !== undefined ? {notes:d.notes} : {}),...(message.planId && workspace.plans.some(p=>p.id===message.planId && normalizedTitle(p.title)===normalizedTitle(d.title)) ? {planId:message.planId} : {})})} onAcceptSuggestion={s=>void action('acceptSuggestion',{suggestion:s,date:s.date,scale:s.scale,durationDays:s.durationDays})}/>)}{pending?.type === 'chat' && pending.planId === activePlanId && (activePlanId || pending.chatId === activeChatId) && <div className="chat-message message-assistant" role="status"><div className="message-avatar"><Sparkles size={14}/></div><div className="message-body waiting-message"><span className="loading-spinner" aria-hidden="true"/> Thinking…</div></div>}<div ref={chatEnd}/></div>
      {decisionMode && <div className="decision-composer"><div><CheckCheck size={16}/><strong>Give your decision a title</strong><button onClick={()=>setDecisionMode(false)} aria-label="Close decision details"><X size={15}/></button></div><input autoFocus aria-label="Decision title" placeholder="e.g. Pottery workshop" value={decisionTitle} onChange={e=>setDecisionTitle(e.target.value)}/><label className="inline-date">Date <span>optional</span><input type="date" min={workspace.today} value={decisionDate} onChange={e=>setDecisionDate(e.target.value)}/></label></div>}
      {activePlanId && <div className="chat-tools"><button type="button" className={researchChoiceOpen?'tool-active':''} aria-expanded={researchChoiceOpen} aria-controls="research-choice" disabled={workspace.mode==='demo'||activeResearchJob?.status==='pending'} onClick={()=>{setDecisionMode(false);if(researchChoiceOpen){setResearchChoiceOpen(false);setResearchMode(null);}else{setResearchMode(null);setResearchChoiceOpen(true);}}} title={workspace.mode==='demo'?'Live research is not available in preview':activeResearchJob?.status==='pending'?'Research is already running for this plan':'Search current options and include sourced results'}><Sparkles size={15}/>{workspace.mode==='demo'?'Research (not live)':researchChoiceOpen?'Hide research options':'Add live research'}</button><button type="button" onClick={()=>setDecisionMode(!decisionMode)}><CheckCheck size={15}/>Save a decision</button></div>}
      {activePlanId && researchChoiceOpen && <fieldset className="research-choice" id="research-choice" aria-describedby="research-choice-note"><legend>Choose research speed</legend><label className={researchMode==='standard'?'research-choice-selected':''}><input type="radio" name="research-mode" value="standard" checked={researchMode==='standard'} onChange={()=>setResearchMode('standard')}/><span><strong>Faster</strong><small>Standard, higher API cost</small></span></label><label className={researchMode==='flex'?'research-choice-selected':''}><input type="radio" name="research-mode" value="flex" checked={researchMode==='flex'} onChange={()=>setResearchMode('flex')}/><span><strong>Lower cost</strong><small>Flex, may take longer</small></span></label><p id="research-choice-note">No charge until you send your research request.</p></fieldset>}
      {!activePlanId && <div className="chat-tools"><button onClick={()=>setDecisionMode(!decisionMode)}><CheckCheck size={15}/>Save a decision</button><button onClick={()=>setTab('ideas')}><Lightbulb size={15}/>Browse ideas</button></div>}
      <form className="chat-compose" onSubmit={e=>{e.preventDefault(); void submitChat();}}><textarea aria-label={decisionMode ? 'Decision notes' : researchChoiceOpen ? 'Research request' : 'Your message'} rows={1} placeholder={decisionMode ? 'Plan notes (optional)' : researchChoiceOpen ? 'What should I research for this plan?' : 'Ask for a small, medium or large date, or leave the date open.'} value={messageText} onChange={e=>setMessageText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submitChat();}}}/><button aria-label={decisionMode ? 'Save decision' : researchChoiceOpen ? 'Send research request' : 'Send message'} title={researchChoiceOpen && !researchMode ? 'Choose a research speed first' : undefined} disabled={busy || !(decisionMode ? decisionTitle.trim() : messageText.trim()) || (researchChoiceOpen && !researchMode)}>{decisionMode ? <Check size={18}/> : <Send size={18}/>}</button></form><p className="compose-caption">Enter to {decisionMode ? 'save' : researchChoiceOpen ? 'send research' : 'send'} · Shift + Enter for a new line</p>
    </section>}

    {tab === 'decisions' && <section className="content-section">
      <div className="section-toolbar"><span>{workspace.plans.filter(p=>!p.done).length} {workspace.plans.filter(p=>!p.done).length===1?'plan':'plans'} to come</span><button className="secondary-button small" onClick={()=>setNewPlan(!newPlan)}><Plus size={16}/>Add a plan</button></div>
      {newPlan && <form className="new-plan-form" onSubmit={e=>{e.preventDefault();if(!planTitle.trim())return;void action('addPlan',{title:planTitle.trim(),date:planDate||null,notes:planNotes.trim(),scale:normalizeDateScale(planTitle,planNotes,planScale),durationDays:planDuration}).then(r=>{if(r){setPlanTitle('');setPlanDate('');setPlanNotes('');setPlanDuration(1);setPlanScale('small');setNewPlan(false);}});}}><div className="form-title"><span>New plan</span><button type="button" onClick={()=>setNewPlan(false)} aria-label="Close"><X size={16}/></button></div><input autoFocus aria-label="Plan name" placeholder="What are you planning?" value={planTitle} onChange={e=>setPlanTitle(e.target.value)} maxLength={120}/><textarea aria-label="Plan notes" placeholder="Add a note (optional)" value={planNotes} onChange={e=>setPlanNotes(e.target.value)} rows={2}/><PlanTimingFields date={planDate} durationDays={planDuration} scale={planScale} title={planTitle} notes={planNotes} minDate={workspace.today} onDateChange={setPlanDate} onDurationChange={setPlanDuration} onScaleChange={setPlanScale}/><div className="form-actions"><button className="primary-button" disabled={!planTitle.trim()||busy}><Check size={16}/>Save</button></div></form>}
      {plansSorted.length===0 ? <div className="empty-card"><CheckCheck size={24}/><h2>No plans yet</h2><p>Accept a suggestion or add something you’ve decided to do together.</p><button className="secondary-button" onClick={()=>setTab('suggestions')}>See suggestions</button></div> : <div className="plan-list">{plansSorted.map(plan=><PlanCard key={plan.id} plan={plan} durationDays={plan.durationDays ?? workspace.ideas.find(idea=>idea.id===plan.ideaId)?.durationDays ?? 1} dateSuggestion={workspace.planDateSuggestions?.[plan.id]} minDate={workspace.today} onChat={()=>openChat(plan.id)} onViewPlan={()=>setViewPlanId(plan.id)} onComplete={()=>void action('completePlan',{id:plan.id})} onSetDate={(date,automaticDate)=>void action('setPlanDate',{id:plan.id,date,...(automaticDate?{automaticDate:true}:{})})} busy={busy} onEdit={values=>action('editPlan',{id:plan.id,...values})} onDelete={()=>action('deletePlan',{id:plan.id})}/>)}</div>}
    </section>}

    {tab === 'availability' && <section className="content-section availability-section">
      <div className="page-heading availability-heading">
        <div><h1>Find a day that works</h1><p>See when you’re both free.</p></div>
      </div>
      <div className="legend availability-legend"><span><i className="legend-self"/>You</span><span><i className="legend-partner"/>Your partner</span><span><i className="legend-common"/>Both</span><span><Heart className="legend-planned" size={13} aria-hidden="true"/>Planned date</span></div>
      <AvailabilityCalendar mode={workspace.mode} month={month} onMonthChange={setMonth} ownDates={ownDates} partnerDates={partnerDates} plannedDates={plannedDates} busy={busy} onOpenPlan={id=>{const plan=workspace.plans.find(item=>item.id===id);if(!plan)return;if(plan.finalizedPlan)setViewPlanId(plan.id);setTab('decisions');if(!plan.finalizedPlan)requestAnimationFrame(()=>document.getElementById(`plan-${plan.id}`)?.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}));}}
        onToggleSingle={date => void action('setDay', { date, available: !ownDates.has(date) })}
        onCommit={(dates, available) => action('setDays', { dates, available })}/>
      <div className="horizon-card"><div className="horizon-icon"><Clock3 size={18}/></div><div className="horizon-copy"><h3>My calendar is up to date until</h3><p>A reminder for dates you haven’t confirmed yet.</p></div><input aria-label="Last date your calendar is up to date" type="date" min={workspace.today} value={horizon} onChange={e=>{setHorizon(e.target.value);void action('setHorizon',{date:e.target.value||null});}}/></div>
      {ownDates.size+partnerDates.size===0 && <p className="helper-copy"><CircleHelp size={14}/> Your partner’s free days will appear here when they mark them.</p>}
    </section>}

    <nav className="bottom-nav" aria-label="Main navigation">{NAV.map(item=>{const Icon=item.icon;return <button key={item.id} className={tab===item.id?'nav-active':''} aria-current={tab===item.id?'page':undefined} aria-label={item.id==='decisions'?'Decided plans':item.label} onClick={()=>setTab(item.id)}><span className="nav-icon"><Icon size={20} strokeWidth={tab===item.id?2.1:1.7}/></span><span>{item.label}</span></button>})}</nav>
    {generatedIdea && <IdeaPreview idea={generatedIdea} error={notice} busy={busy} saving={pending?.type === 'addIdea'} onDeny={()=>setGeneratedIdea(null)} onAccept={(scale,durationDays)=>void action('addIdea',{text:generatedIdea.title,notes:generatedIdea.notes,scale,durationDays}).then(r=>{if(r)setGeneratedIdea(null);})}/>}
    {viewedPlan && <SavedPlanDialog plan={viewedPlan} onClose={()=>setViewPlanId(null)}/>}
    {settingsOpen && <div className="modal-scrim" onMouseDown={e=>{if(e.target===e.currentTarget)closeSettings();}}><section className="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-heading"><div className="settings-title"><h2 id="settings-heading">Settings</h2><button onClick={closeSettings} aria-label="Close settings"><X size={19}/></button></div><div className="settings-item"><div className="setting-icon"><Bell size={18}/></div><div className="setting-copy"><h3>Suggestion notifications</h3><p>Get a note when a new idea arrives.</p></div><button className={`switch ${notificationsOn?'switch-on':''}`} role="switch" aria-checked={notificationsOn} aria-label="Toggle notifications" onClick={()=>notificationsOn?void stopNotifications():void beginInstall()}><span/></button></div><div className="memory-settings"><h3>Shared memory</h3><p>Notes the AI uses to remember what you both like. You can reset them for both of you.</p>{workspace.dateMemory?.length ? <ul>{workspace.dateMemory.map((note, index)=><li key={`${index}-${note}`}>{note}</li>)}</ul> : null}{workspace.ideaPreferences?.length ? <><p><strong>From ideas and decisions</strong></p><ul>{workspace.ideaPreferences.map(note => <li key={note}>{note}</li>)}</ul></> : null}{hasPlanningPreferences && <div className="planning-preferences"><p><strong>Planning preferences</strong></p><p>Chat asks before using these in a new plan.</p><dl>{PLANNING_PREFERENCE_KEYS.filter(key=>workspace.planningPreferences?.[key]?.trim()).map(key=><div key={key}><dt>{PLANNING_PREFERENCE_LABELS[key]}</dt><dd>{workspace.planningPreferences?.[key]}</dd></div>)}</dl></div>}{!workspace.dateMemory?.length && !workspace.ideaPreferences?.length && !hasPlanningPreferences && <p className="memory-empty">No shared preference notes yet.</p>}{confirmResetMemory ? <div className="memory-confirm" role="group" aria-label="Confirm reset shared preference notes"><p>Clear the saved preferences for both of you? Your chat messages stay in history.</p><div><button className="secondary-button small" onClick={()=>setConfirmResetMemory(false)}>Cancel</button><button className="delete-confirm-button" disabled={busy} onClick={()=>void action('resetMemory').then(next=>{if(next)setConfirmResetMemory(false);})}>{pending?.type === 'resetMemory' ? 'Resetting…' : 'Reset notes'}</button></div></div> : <button className="secondary-button small" disabled={busy || (!workspace.dateMemory?.length && !workspace.ideaPreferences?.length && !hasPlanningPreferences)} onClick={()=>setConfirmResetMemory(true)}>Reset notes</button>}</div>{workspace.mode==='live'&&(workspace.members.length===1||workspace.canInvitePartner===true)&&<PartnerInvite/>}<div className="privacy-note"><Shield size={17}/><p>Your ideas and availability are shared only with the person you plan with. Preview data is saved in this browser.</p></div>{workspace.mode==='live'&&<><a className="setup-settings-link" href="/setup">Installation setup status</a><a className="setup-settings-link" href="/setup/guide">Setup and usage guide</a></>}{workspace.mode==='live'&&<button className="logout-button" onClick={async()=>{await fetch('/api/auth',{method:'DELETE'});closeSettings();setDrafts({});setSelectedChatId(null);setAuthRequired(true);setWorkspace(null);}}><LogOut size={17}/>Sign out</button>}</section></div>}
  </main>;
}

function PlanCard({plan,durationDays,dateSuggestion,minDate,onChat,onViewPlan,onComplete,onSetDate,busy,onEdit,onDelete}:{plan:Plan;durationDays:number;dateSuggestion?:NonNullable<Workspace['planDateSuggestions']>[string];minDate:string;onChat:()=>void;onViewPlan:()=>void;onComplete:()=>void;onSetDate:(date:string,automaticDate?:boolean)=>void;busy:boolean;onEdit:(values:{title:string;notes:string;date:string|null;scale:DateScale;durationDays:number})=>Promise<Workspace|null>;onDelete:()=>Promise<Workspace|null>}){
  const [editing,setEditing] = useState(false);
  const [deleting,setDeleting] = useState(false);
  const [title,setTitle] = useState(plan.title);
  const [notes,setNotes] = useState(plan.notes);
  const [date,setDate] = useState(plan.date ?? '');
  const [draftDuration,setDraftDuration] = useState(plan.durationDays ?? 1);
  const [scale,setScale] = useState<DateScale>(plan.scale ?? 'small');
  return <article id={`plan-${plan.id}`} className={`plan-card ${plan.done?'plan-done':''}`}><div className="plan-date-mark">{plan.date ? <><span>{new Date(`${plan.date}T12:00:00`).getDate()}</span><small>{new Date(`${plan.date}T12:00:00`).toLocaleDateString('en-GB',{month:'short'})}</small></> : <CalendarDays size={19}/>}</div><div className="plan-main">{editing ? <form className="plan-edit-form" onSubmit={e=>{e.preventDefault();if(title.trim())void onEdit({title:title.trim(),notes:notes.trim(),date:date||null,scale,durationDays:draftDuration}).then(r=>{if(r)setEditing(false);});}}><label>Title<input autoFocus value={title} maxLength={120} onChange={e=>setTitle(e.target.value)}/></label><label>Notes<textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2}/></label><PlanTimingFields date={date} durationDays={draftDuration} scale={scale} title={title} notes={notes} minDate={minDate} onDateChange={setDate} onDurationChange={setDraftDuration} onScaleChange={setScale}/><div className="plan-edit-actions"><button type="button" className="secondary-button small" onClick={()=>setEditing(false)}>Cancel</button><button className="primary-button" disabled={busy||!title.trim()}>Save</button></div></form> : <><div className="plan-heading"><h2>{plan.title}</h2>{plan.done&&<span className="done-chip"><Check size={12}/>Done</span>}</div>{plan.date&&<p className="plan-when">{prettyDateRange(plan.date, durationDays)}</p>}{!plan.date&&<>{dateSuggestion?.date ? <div className="plan-date-suggestion"><span>Suggested range · {prettyDateRange(dateSuggestion.date,durationDays)}</span><button type="button" disabled={busy} onClick={()=>onSetDate(dateSuggestion.date!,true)}>Use suggested dates</button></div> : <p className="plan-date-reason">{dateSuggestion?.reason === 'availability' ? 'No shared available range found yet.' : dateSuggestion?.reason === 'constraints' ? 'The saved constraints leave no suitable range yet.' : dateSuggestion?.reason === 'duration' ? 'No suitable window is long enough for this plan yet.' : 'Add availability to find a suggested range.'}</p>}<label className="plan-date-picker">Choose a date <input aria-label={`Choose a date for ${plan.title}`} type="date" min={minDate} onChange={e=>{if(e.target.value)onSetDate(e.target.value)}}/></label></>}{plan.notes&&<p className="plan-notes">{plan.notes}</p>}<p className="plan-scale-summary">{(plan.scale ?? 'small')[0].toLocaleUpperCase()+(plan.scale ?? 'small').slice(1)} · {durationDays} {durationDays===1?'day':'days'}</p>{plan.finalizedPlan&&<p className="saved-plan-summary"><Check size={13}/> A reply has been saved as your plan</p>}<div className="plan-actions">{!plan.done&&<button className="completed-action" onClick={onComplete}><Check size={14}/>We did it</button>}<button onClick={onChat}><MessageCircle size={14}/>{plan.done?'Back to chat':'Plan together'}</button>{plan.finalizedPlan&&<button onClick={onViewPlan}><CheckCheck size={14}/>View the plan</button>}<button onClick={()=>{setTitle(plan.title);setNotes(plan.notes);setDate(plan.date ?? '');setDraftDuration(plan.durationDays ?? 1);setScale(plan.scale ?? 'small');setDeleting(false);setEditing(true);}}><Pencil size={14}/>Edit</button><button onClick={()=>setDeleting(true)}><Trash2 size={14}/>Delete</button></div>{deleting&&<div className="idea-delete-confirm" role="group" aria-label={`Confirm deleting ${plan.title}`}><span>Delete “{plan.title}”?</span><button className="secondary-button small" onClick={()=>setDeleting(false)}>Keep</button><button className="delete-confirm-button" disabled={busy} onClick={()=>void onDelete()}>Delete</button></div>}</>}</div></article>;
}

function IdeaPreview({idea,error,busy,saving,onDeny,onAccept}:{idea:{title:string;notes:string;scale?:DateScale;durationDays?:number;model?:string};error:string;busy:boolean;saving:boolean;onDeny:()=>void;onAccept:(scale:DateScale,durationDays:number)=>void}){
  const dialog = useRef<HTMLDialogElement>(null);
  const [scale,setScale] = useState<DateScale>(idea.scale ?? 'small');
  const [durationDays,setDurationDays] = useState(idea.durationDays ?? 1);
  useEffect(()=>{ dialog.current?.showModal(); },[]);
  return <dialog ref={dialog} className="idea-preview" aria-labelledby="idea-preview-title" onCancel={e=>{if(busy)e.preventDefault();else onDeny();}}><div className="settings-title"><h2 id="idea-preview-title">A new idea for you</h2></div><h3>{idea.title}</h3>{idea.notes&&<p>{idea.notes}</p>}{idea.model&&<p className="idea-model">{formatModel(idea.model)}</p>}<div className="plan-timing-fields"><label><span>Scale</span><select aria-label="Idea scale" value={scale} onChange={e=>setScale(e.target.value as DateScale)}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></label><label><span>Duration</span><input aria-label="Idea duration in days" type="number" min={1} max={Math.max(366,durationDays)} value={durationDays} onChange={e=>{const days=Number(e.target.value);if(Number.isInteger(days)&&days>=1&&days<=Math.max(366,durationDays))setDurationDays(days);}}/></label></div><div className="idea-preview-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onDeny}>Deny</button><button type="button" className="primary-button" disabled={busy} onClick={()=>onAccept(scale,durationDays)}>{saving?'Adding…':'Accept'}</button></div>{saving&&<p role="status">Adding your idea…</p>}{error&&<p role="alert" className="idea-preview-error">{error}</p>}</dialog>;
}

function ChatBubble({message,members,viewerId,decisionSaved,finalized,hasSavedPlan,canFinalize,savingPlan,preferenceReviewLatest,busy,onPlanningPreferenceResponse,onFinishPlan,onSaveDecision,onAcceptSuggestion}:{message:ChatMessage;members:Workspace['members'];viewerId:string;decisionSaved:boolean;finalized:boolean;hasSavedPlan:boolean;canFinalize:boolean;savingPlan:boolean;preferenceReviewLatest:boolean;busy:boolean;onPlanningPreferenceResponse:(response:string)=>void;onFinishPlan:()=>void;onSaveDecision:(d:NonNullable<ChatMessage['decision']>)=>void;onAcceptSuggestion:(s:Suggestion)=>void}){
  const author = message.role === 'user' ? members.find(member => member.id === message.authorId) : undefined;
  const ownMessage = Boolean(author && author.id === viewerId);
  const actor = author ? (ownMessage && author.name.toLowerCase() !== 'you' ? `${author.name} (you)` : author.name) : 'Unknown person';
  return <article className={`chat-message ${message.role==='user'?(ownMessage?'message-user':'message-partner'):'message-assistant'}`} aria-label={message.role === 'user' ? `Message from ${actor}` : 'Assistant message'}><div className="message-avatar" aria-hidden="true">{message.role==='assistant'?<Sparkles size={14}/>:author?.name.trim()?<span>{Array.from(author.name.trim())[0].toLocaleUpperCase()}</span>:<UserRound size={14}/>}</div><div className="message-body">{message.role==='user'&&<span className="message-actor">{actor}</span>}<MessageContent content={message.content}/>{message.sources?.length ? <div className="sources"><strong>Sources</strong>{message.sources.map((s,i)=>isSafeExternalUrl(s.url)?<a key={i} href={s.url} target="_blank" rel="noopener noreferrer">{s.title}<ArrowUpRight size={12}/></a>:<span key={i}>{s.title}</span>)}</div>:null}{message.suggestion&&<div className="chat-proposal"><span><Sparkles size={14}/> A suggestion</span><h3>{message.suggestion.title}</h3><p>{message.suggestion.detail}</p>{message.suggestion.model&&message.suggestion.model!==message.model&&<small className="proposal-model">{formatModel(message.suggestion.model)}</small>}<button className="message-save" onClick={()=>onAcceptSuggestion(message.suggestion!)}><Check size={14}/> We’ve decided</button></div>}{message.decision&&<div className="chat-decision"><CheckCheck size={15}/><div><strong>{message.decision.title}</strong><span>{message.decision.date?prettyDate(message.decision.date):'No date chosen'}</span></div>{decisionSaved?<span className="decision-saved">Saved to plans</span>:<button className="message-save" onClick={()=>onSaveDecision(message.decision!)}><Plus size={14}/> Save to plans</button>}</div>}{message.planningPreferenceReview&&preferenceReviewLatest&&<div className="preference-review"><div><button type="button" className="secondary-button small" disabled={busy} onClick={()=>onPlanningPreferenceResponse('Use different details.')}>Use different details</button><button type="button" className="primary-button small" disabled={busy} onClick={()=>onPlanningPreferenceResponse('Yes, use these preferences.')}>Use these preferences</button></div></div>}{finalized&&<div className="finalized-reply"><Check size={13}/>Saved plan</div>}{canFinalize&&!finalized&&<button type="button" className="message-save finish-plan-button" disabled={savingPlan} onClick={onFinishPlan}><CheckCheck size={14}/>{savingPlan?'Saving…':hasSavedPlan?'Update saved plan':'Finish planning'}</button>}<div className="message-meta"><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}</time>{message.role==='assistant'&&message.model&&<span>{formatModel(message.model)}</span>}</div></div></article>;
}

function SavedPlanDialog({plan,onClose}:{plan:Plan;onClose:()=>void}){
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{ dialog.current?.showModal(); },[]);
  const finalized = plan.finalizedPlan!;
  return <dialog ref={dialog} className="saved-plan-dialog" aria-labelledby="saved-plan-title" onCancel={onClose}>
    <div className="saved-plan-heading"><div><span className="saved-plan-eyebrow"><CheckCheck size={14}/>Saved plan</span><h2 id="saved-plan-title">{plan.title}</h2><p>{plan.date ? prettyDateRange(plan.date, plan.durationDays ?? 1) : 'No date chosen'}</p></div><button type="button" aria-label="Close saved plan" onClick={onClose}><X size={19}/></button></div>
    <article className="saved-plan-content"><MessageContent content={finalized.content}/>{finalized.sources?.length ? <div className="sources"><strong>Sources</strong>{finalized.sources.map((source,index)=>isSafeExternalUrl(source.url)?<a key={`${source.url}-${index}`} href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ArrowUpRight size={12}/></a>:<span key={`${source.title}-${index}`}>{source.title}</span>)}</div>:null}</article>
    {finalized.model&&<p className="saved-plan-model">{formatModel(finalized.model)}</p>}
    <div className="saved-plan-actions"><button type="button" className="primary-button" onClick={onClose}>Close</button></div>
  </dialog>;
}

function LoginScreen({onSuccess}:{onSuccess:()=>void}){
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not sign in.');
      onSuccess();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-shell">
    <div className="login-card">
      <div className="brand-mark">d.</div>
      <h1>Sign in</h1>
      <AuthTabs active="sign-in" />
      <form onSubmit={signIn}>
        <label>Email address<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></label>
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="primary-button login-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}<ArrowUpRight size={16} /></button>
      </form>
    </div>
  </main>;
}
