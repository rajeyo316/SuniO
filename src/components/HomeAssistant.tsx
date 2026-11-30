import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConversationProvider, useConversation } from '@elevenlabs/react';
import {
  ArrowRight,
  ArrowUpIcon,
  BellOff,
  Check,
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  FileTextIcon,
  LoaderCircleIcon,
  Mic,
  MicOff,
  PaperclipIcon,
  Pencil,
  PencilIcon,
  PhoneOff,
  RefreshCcwIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2,
  X,
} from 'lucide-react';
import { TextReveal } from '@/components/ui/text-reveal';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import {
  Message,
  MessageActionButton,
  MessageContent,
  MessageFooter,
} from '@/components/ui/message';
import { api } from '../lib/api';
import {
  getUploadTypeLabel,
  inferAttachmentMimeType,
  SUPPORTED_UPLOAD_MIME_TYPES,
} from '../lib/fileUploadValidation';
import { playBubblePopSoundOnce, unlockAudioContext } from '../lib/soundEffects';
import { formatCurrencyLabel, formatCurrencySymbol } from '../lib/utils';
import { LiveTranscribeFallbackClient } from '../lib/liveAudioClient';
import {
  evaluateCalcSteps,
  formatPaiseAmount,
  parseLiveUtteranceDeterministically,
  type CalcOperator,
  type LiveCalcStep,
} from '../lib/liveCalculator';
import type {
  ActionTargetSection,
  AppLanguage,
  BackgroundJobRecord,
  ConversationMessage,
  ElevenLabsMessageItem,
  ExecutedActionRecord,
  MessageFeedback,
  PendingConfirmResultItem,
  PendingReviewStatus,
  ProcessTraceStep,
  ReviewActionDraft,
  UserProfile,
  WorkspaceSection,
  WorkspaceUpdates,
} from '../types';
import { GlassIrisOrb, type OrbState } from './GlassIrisOrb';
import { GreetingText } from './GreetingText';
import { LiveCalculator } from './LiveCalculator';
import { PromptPlaceholder } from './PromptPlaceholder';
import ThoughtLine from './ThoughtLine';
import VoicePill, { type VoicePillStopReason } from './VoicePill';
import { MagneticButton, SplitHeading } from './SunioMotion';

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

type UploadCardItem = {
  id: string;
  name: string;
  fileTypeLabel: string;
  isPdf: boolean;
  sizeBytes: number;
  previewUrl?: string;
  status: 'uploading' | 'uploaded' | 'failed';
  progress: number;
  error?: string;
  jobId?: string;
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechLocale(language: AppLanguage): string {
  switch (language) {
    case 'Hindi':
      return 'hi-IN';
    case 'Hinglish':
      return 'en-IN';
    case 'Bengali':
      return 'bn-IN';
    case 'Telugu':
      return 'te-IN';
    case 'Kannada':
      return 'kn-IN';
    default:
      return 'en-IN';
  }
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestMicrophoneStreamWithEchoCancellation(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

function normalizeEchoText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripAgentStageDirections(rawText: string): string {
  return rawText
    .replace(/\[[^\]]{1,48}\]/g, ' ')
    .replace(
      /^\s*\((?:warmly|softly|gently|happily|cheerfully|calmly|excitedly|laughs|chuckles|sighs|whispers|smiles)[^)]*\)\s*/i,
      ' '
    )
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const ECHO_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'for',
  'hai',
  'i',
  'in',
  'is',
  'ka',
  'ke',
  'ki',
  'ko',
  'me',
  'of',
  'on',
  'the',
  'to',
  'you',
]);

const SECTION_LABELS: Record<ActionTargetSection, string> = {
  expenses: 'Expenses',
  reminders: 'Reminders',
  grocery: 'Grocery',
  money_lent: 'Money Lent',
  thoughts: 'Thoughts',
};

const SILENCE_AUTO_FINISH_MS = 10000;
const DOCKED_BOTTOM_CLEARANCE = 58;
const AGENT_POST_SPEECH_MUTE_TAIL_MS = 380;

function getWordRevealSpeed(text: string): number {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return Math.min(2.1, Math.max(1.0, 0.92 + words * 0.045));
}

interface HomeAssistantProps {
  profile: UserProfile | null;
  language: AppLanguage;
  conversationId: number | null;
  messages: ConversationMessage[];
  backgroundJobs?: BackgroundJobRecord[];
  onJobCreated?: (job: BackgroundJobRecord, inlineMessages?: ConversationMessage[]) => Promise<void>;
  pendingDroppedBatch?: { id: string; files: File[] } | null;
  onDroppedBatchConsumed?: (batchId: string) => void;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotificationPermission: () => Promise<void>;
  websocketSupported?: boolean;
  onConversationUpdated: (
    conversationId: number,
    newMessages?: ConversationMessage[],
    replaceFromMessageId?: number,
    patchMessage?: {
      matchId: number;
      patch: Partial<ConversationMessage>;
    }
  ) => Promise<void>;
  onNavigateSection: (section: WorkspaceSection, highlightId?: number) => void;
  onDataMutated: () => Promise<WorkspaceUpdates | void>;
  onWorkspaceUpdates?: (updates?: WorkspaceUpdates) => void;
}

function verifyRefreshedActions(
  actions: ExecutedActionRecord[],
  refreshed: WorkspaceUpdates | void
): void {
  if (!refreshed || actions.length === 0) return;
  for (const act of actions) {
    if (act.actionType.endsWith('_delete') || act.actionType === 'grocery_remove') {
      continue;
    }
    if (act.targetSection === 'expenses') {
      if (!refreshed.expenses) {
        throw new Error('Could not reload Expenses from the database after saving.');
      }
      if (!refreshed.expenses.items.some((item) => item.id === act.recordId)) {
        throw new Error(
          'Saved record could not be verified on the Expenses endpoint (ephemeral serverless instance mismatch).'
        );
      }
    } else if (act.targetSection === 'reminders') {
      if (!refreshed.reminders) {
        throw new Error('Could not reload Reminders from the database after saving.');
      }
      if (!refreshed.reminders.some((item) => item.id === act.recordId)) {
        throw new Error(
          'Saved reminder could not be verified on the Reminders endpoint (ephemeral serverless instance mismatch).'
        );
      }
    } else if (act.targetSection === 'grocery') {
      if (!refreshed.groceries) {
        throw new Error('Could not reload Grocery list from the database after saving.');
      }
      if (!refreshed.groceries.some((item) => item.id === act.recordId)) {
        throw new Error(
          'Saved grocery item could not be verified on the Grocery endpoint (ephemeral serverless instance mismatch).'
        );
      }
    } else if (act.targetSection === 'money_lent') {
      if (!refreshed.moneyLent) {
        throw new Error('Could not reload Money Lent from the database after saving.');
      }
      if (!refreshed.moneyLent.items.some((item) => item.id === act.recordId)) {
        throw new Error(
          'Saved lending record could not be verified on the Money Lent endpoint (ephemeral serverless instance mismatch).'
        );
      }
    } else if (act.targetSection === 'thoughts') {
      if (!refreshed.thoughts) {
        throw new Error('Could not reload Thoughts from the database after saving.');
      }
      if (!refreshed.thoughts.some((item) => item.id === act.recordId)) {
        throw new Error(
          'Saved thought could not be verified on the Thoughts endpoint (ephemeral serverless instance mismatch).'
        );
      }
    }
  }
}

interface HomeAssistantStageProps extends HomeAssistantProps {
  agentMicMuted: boolean;
  onSetAgentMicMuted: (muted: boolean) => void;
}

function HomeAssistantStage({
  profile,
  language,
  conversationId,
  messages,
  backgroundJobs = [],
  onJobCreated,
  pendingDroppedBatch = null,
  onDroppedBatchConsumed,
  notificationPermission,
  onRequestNotificationPermission,
  websocketSupported = true,
  onConversationUpdated,
  onNavigateSection,
  onDataMutated,
  onWorkspaceUpdates,
  agentMicMuted,
  onSetAgentMicMuted,
}: HomeAssistantStageProps) {
  const [orbState, setOrbState] = useState<OrbState>('idle');
  const orbStateRef = useRef<OrbState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [vadPhase, setVadPhase] = useState<'ready' | 'speaking' | 'paused'>('ready');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [typedInput, setTypedInput] = useState('');
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadingFileNames, setUploadingFileNames] = useState<string[]>([]);
  const [uploadCards, setUploadCards] = useState<UploadCardItem[]>([]);
  const [uploadLimits, setUploadLimits] = useState<{ maxFileSizeBytes: number; maxFiles: number }>({
    maxFileSizeBytes: 10 * 1024 * 1024,
    maxFiles: 5,
  });
  const uploadAbortRef = useRef<AbortController | null>(null);
  const replacingCardIdRef = useRef<string | null>(null);
  const lastConsumedDropIdRef = useRef<string | null>(null);
  const uploadCardsRef = useRef<UploadCardItem[]>([]);
  const [, setDocStageIdx] = useState(0);
  const isOrbStartingRef = useRef(false);
  const dictatePendingPopRef = useRef(false);
  const dictateCancelledDuringPopRef = useRef(false);
  const dictatePopGenRef = useRef(0);
  const [reviewDraftsByMsgId, setReviewDraftsByMsgId] = useState<
    Record<number, Array<ReviewActionDraft & { selected: boolean }>>
  >({});
  const [editingReviewMsgId, setEditingReviewMsgId] = useState<number | null>(null);
  const [savingPendingEditsMsgId, setSavingPendingEditsMsgId] = useState<number | null>(null);
  const [discardingReviewMsgId, setDiscardingReviewMsgId] = useState<number | null>(null);
  const [confirmingReviewMsgId, setConfirmingReviewMsgId] = useState<number | null>(null);
  const confirmingReviewRef = useRef<Set<number>>(new Set());
  const confirmIdemKeyByMsgRef = useRef<Record<number, string>>({});
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerFileInputRef = useRef<HTMLInputElement>(null);
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);
  const [isTranscribingEdit, setIsTranscribingEdit] = useState(false);
  const [isSubmittingDictate, setIsSubmittingDictate] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [thinkingStepIdx, setThinkingStepIdx] = useState(0);
  const [pendingUserTurn, setPendingUserTurn] = useState<{
    text: string;
    source: 'voice' | 'text';
    hasAudio?: boolean;
    attachmentNames?: string[];
  } | null>(null);

  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [savingEdit, setSavingEdit] = useState(false);

  // Message actions state (copy, feedback, edit dialog, retry)
  const [copiedMsgId, setCopiedMsgId] = useState<number | null>(null);
  const [feedbackOverrides, setFeedbackOverrides] = useState<Record<number, MessageFeedback>>({});
  const [editingUserMsg, setEditingUserMsg] = useState<ConversationMessage | null>(null);
  const [editUserMsgDraft, setEditUserMsgDraft] = useState('');
  const [retryingMsgId, setRetryingMsgId] = useState<number | null>(null);

  // Live calculator inline overrides (when user manually edits/removes an entry mid-session)
  const [customCalcSteps, setCustomCalcSteps] = useState<LiveCalcStep[] | null>(null);
  const [editingCalcStepId, setEditingCalcStepId] = useState<string | null>(null);
  const [calcStepDraftVal, setCalcStepDraftVal] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcribeFallbackRef = useRef<LiveTranscribeFallbackClient | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelRafRef = useRef<number>(0);
  const isListeningActiveRef = useRef<boolean>(false);
  const isStoppingListeningRef = useRef<boolean>(false);
  const isSubmittingDictateRef = useRef<boolean>(false);
  const typedInputRef = useRef<string>('');
  const editingCalcStepIdRef = useRef<string | null>(null);
  const prevConversationIdRef = useRef<number | null>(conversationId);
  const hasSpokenRef = useRef<boolean>(false);
  const firstVoiceAtRef = useRef<number>(0);
  const lastVoiceActivityAtRef = useRef<number>(0);
  const silenceMonitorRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const committedTranscriptRef = useRef<string>('');
  const liveTranscriptRef = useRef<string>('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const skipReplayVoiceMsgIdsRef = useRef<Set<number>>(new Set());
  const revealedMsgIdsRef = useRef<Set<number>>(new Set());
  const [stageHeight, setStageHeight] = useState(560);

  // Independent ElevenLabs Conversational AI state ("Speak with Agent")
  const [isAgentStarting, setIsAgentStarting] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentAudioLevel, setAgentAudioLevel] = useState(0);
  const [agentMessages, setAgentMessages] = useState<ElevenLabsMessageItem[]>([]);
  const [agentPanelOpen, setAgentPanelOpen] = useState(false);
  const [userAgentMicMuted, setUserAgentMicMuted] = useState(false);
  const [agentSpeakingDucking, setAgentSpeakingDucking] = useState(false);
  const agentEndSessionRef = useRef<(() => void) | null>(null);
  const agentSessionGenRef = useRef(0);
  const agentSessionUuidRef = useRef('');
  const agentLinkedConvIdRef = useRef<number | null>(conversationId);
  const agentSpeakingDuckingRef = useRef(false);
  const agentDuckingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAgentSpeakingEndAtRef = useRef(0);
  const recentAgentUtterancesRef = useRef<Array<{ text: string; at: number }>>([]);
  const processedAgentEventsRef = useRef<Set<string>>(new Set());
  const lastAgentTurnResultRef = useRef<{
    normText: string;
    at: number;
    speechResponse: string;
    actions: ExecutedActionRecord[];
    reviewItems?: ReviewActionDraft[];
    needsClarification: boolean;
    clarificationQuestion: string | null;
  } | null>(null);
  const agentActionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const isAgentConnectedRef = useRef(false);
  const agentHasConnectedThisAttemptRef = useRef(false);
  const agentUsedCachedCredRef = useRef(false);
  const agentRetriedFreshCredRef = useRef(false);
  const agentFallbackWebSocketRef = useRef<{ signedUrl: string; voiceId: string; gen: number } | null>(null);
  const latestLanguageRef = useRef(language);
  const latestCurrencyRef = useRef(profile?.currency || 'INR');
  const latestNotifPermRef = useRef(notificationPermission);
  const conversationApiRef = useRef<ReturnType<typeof useConversation> | null>(null);

  useEffect(() => {
    orbStateRef.current = orbState;
  }, [orbState]);

  useEffect(() => {
    typedInputRef.current = typedInput;
  }, [typedInput]);

  useEffect(() => {
    editingCalcStepIdRef.current = editingCalcStepId;
  }, [editingCalcStepId]);

  useEffect(() => {
    uploadCardsRef.current = uploadCards;
  }, [uploadCards]);

  useEffect(() => {
    let active = true;
    void api
      .getUploadConfig()
      .then((cfg) => {
        if (!active) return;
        if (cfg.maxFileSizeBytes > 0 && cfg.maxFiles > 0) {
          setUploadLimits({
            maxFileSizeBytes: cfg.maxFileSizeBytes,
            maxFiles: cfg.maxFiles,
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      uploadAbortRef.current?.abort();
      for (const card of uploadCardsRef.current) {
        if (card.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(card.previewUrl);
        }
      }
    };
  }, []);

  useEffect(() => {
    latestLanguageRef.current = language;
  }, [language]);

  useEffect(() => {
    latestNotifPermRef.current = notificationPermission;
  }, [notificationPermission]);

  useEffect(() => {
    agentLinkedConvIdRef.current = conversationId;
  }, [conversationId]);

  const currency = profile?.currency || 'INR';

  useEffect(() => {
    latestCurrencyRef.current = currency;
  }, [currency]);

  const clearAgentDuckingTimer = useCallback(() => {
    if (agentDuckingTimerRef.current) {
      clearTimeout(agentDuckingTimerRef.current);
      agentDuckingTimerRef.current = null;
    }
  }, []);

  const setDuckingState = useCallback(
    (ducked: boolean) => {
      agentSpeakingDuckingRef.current = ducked;
      setAgentSpeakingDucking(ducked);
    },
    []
  );

  const isLikelyAgentEcho = useCallback((rawUserText: string): boolean => {
    const userNorm = normalizeEchoText(rawUserText);
    if (!userNorm) return true;

    const now = Date.now();
    const recentAgent = recentAgentUtterancesRef.current.filter(
      (entry) => now - entry.at <= 12000
    );
    recentAgentUtterancesRef.current = recentAgent;

    const nearAgentPlayback =
      agentSpeakingDuckingRef.current || now - lastAgentSpeakingEndAtRef.current < 900;

    for (const entry of recentAgent) {
      if (!entry.text) continue;
      if (entry.text === userNorm && now - entry.at <= 6000) {
        return true;
      }
      if (!nearAgentPlayback) continue;

      if (userNorm.length >= 16 && entry.text.includes(userNorm)) {
        return true;
      }

      const agentWordSet = new Set(entry.text.split(' ').filter(Boolean));
      const meaningfulUserWords = userNorm
        .split(' ')
        .filter((w) => w.length >= 2 && !ECHO_STOPWORDS.has(w));
      if (meaningfulUserWords.length >= 4) {
        let matched = 0;
        for (const w of meaningfulUserWords) {
          if (agentWordSet.has(w)) matched += 1;
        }
        if (matched / meaningfulUserWords.length >= 0.85) {
          return true;
        }
      }
    }

    return false;
  }, []);

  const notifyExecutedActions = useCallback(
    (actions: ExecutedActionRecord[], results?: PendingConfirmResultItem[]) => {
      const savedActions = (actions || []).filter(
        (a) => !a.actionType.endsWith('_delete') && a.actionType !== 'grocery_remove'
      );
      if (savedActions.length > 0) {
        const groupedBySection = new Map<ActionTargetSection, ExecutedActionRecord[]>();
        for (const action of savedActions) {
          const existing = groupedBySection.get(action.targetSection) || [];
          existing.push(action);
          groupedBySection.set(action.targetSection, existing);
        }

        for (const [section, sectionActions] of groupedBySection.entries()) {
          const categoryLabel = SECTION_LABELS[section] || section;
          const summaryList = sectionActions
            .map((a) => a.summary)
            .filter(Boolean)
            .slice(0, 3)
            .join(' · ');
          const extraCount = sectionActions.length > 3 ? ` +${sectionActions.length - 3} more` : '';
          const firstRecordId = sectionActions[0]?.recordId;

          const toastId = toast.add({
            category: categoryLabel,
            title: `${categoryLabel} set`,
            description: summaryList ? `${summaryList}${extraCount}` : `Saved to ${categoryLabel}.`,
            actionProps: {
              children: 'View',
              onClick() {
                toast.close(toastId);
                onNavigateSection(section, firstRecordId);
              },
            },
          });
        }
      } else if (results && results.some((r) => r.status === 'saved')) {
        const savedResults = results.filter((r) => r.status === 'saved');
        const toastId = toast.add({
          title: 'Changes saved',
          description: savedResults.map((r) => r.summary).filter(Boolean).join(' · '),
          actionProps: {
            children: 'Undo',
            onClick() {
              toast.close(toastId);
            },
          },
        });
      }

      const createdReminder = (actions || []).some(
        (a) => a.actionType === 'reminder_add' || a.actionType === 'reminder_update'
      );
      if (createdReminder && latestNotifPermRef.current === 'default') {
        void onRequestNotificationPermission().catch(() => {});
      }
    },
    [onNavigateSection, onRequestNotificationPermission]
  );

  const processAgentUserTranscript = useCallback(
    async (opts: { turnMsgId: string; text: string; idempotencyKey: string }) => {
      const { turnMsgId, text, idempotencyKey } = opts;
      const activeLang = latestLanguageRef.current;

      try {
        const res = await api.processCommand({
          text,
          source: 'voice',
          conversationId: agentLinkedConvIdRef.current,
          language: activeLang,
          timezone:
            typeof Intl !== 'undefined'
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : 'UTC',
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
          idempotencyKey,
        });

        agentLinkedConvIdRef.current = res.conversationId;

        const nowIso = new Date().toISOString();
        const userMsg: ConversationMessage = {
          id: res.userMessageId,
          conversation_id: res.conversationId,
          role: 'user',
          source: 'voice',
          raw_text: res.transcript || text,
          transcript_language: activeLang,
          needs_clarification: false,
          clarification_question: null,
          actions: [],
          created_at: nowIso,
        };
        const assistantMsg: ConversationMessage = {
          id: res.assistantMessageId,
          conversation_id: res.conversationId,
          role: 'assistant',
          source: 'voice',
          raw_text: res.replyText,
          transcript_language: activeLang,
          needs_clarification: res.needsClarification,
          clarification_question: res.clarificationQuestion,
          actions: res.actions,
          review_items: res.reviewItems,
          review_status: res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
          trace_steps: res.processSteps,
          reasoning: res.reasoning,
          thinking_ms: res.thinkingMs,
          feedback: null,
          created_at: nowIso,
        };

        skipReplayVoiceMsgIdsRef.current.add(res.userMessageId);
        let verifiedSave = res.actions.length === 0;
        let verifyErrorMsg: string | null = null;
        if (res.actions.length > 0) {
          try {
            const refreshed = await onDataMutated();
            verifyRefreshedActions(res.actions, refreshed);
            onWorkspaceUpdates?.(res.workspaceUpdates);
            verifiedSave = true;
            notifyExecutedActions(res.actions);
          } catch (refreshErr: unknown) {
            verifyErrorMsg =
              refreshErr instanceof Error
                ? refreshErr.message
                : 'Failed to verify saved record in section lists.';
            setAgentError(verifyErrorMsg);
          }
        }

        if ((res.actions.length > 0 && verifiedSave) || res.reviewStatus === 'discarded') {
          await onConversationUpdated(res.conversationId);
        } else {
          await onConversationUpdated(res.conversationId, [userMsg, assistantMsg]);
        }

        setAgentMessages((prev) =>
          prev.map((m) => {
            if (m.id === turnMsgId) {
              return {
                ...m,
                processing: false,
                actions: verifiedSave ? res.actions : [],
                reviewItems: res.reviewItems,
                reviewStatus:
                  res.actions.length > 0 && !verifiedSave
                    ? 'pending'
                    : res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
                needsClarification: res.needsClarification,
                clarificationQuestion: res.clarificationQuestion,
                assistantMessageId: res.assistantMessageId,
                conversationId: res.conversationId,
              };
            }
            if (
              ((res.actions.length > 0 && verifiedSave) || res.reviewStatus === 'discarded') &&
              m.reviewStatus === 'pending' &&
              m.conversationId === res.conversationId
            ) {
              return {
                ...m,
                reviewItems: [],
                reviewStatus: res.actions.length > 0 ? 'confirmed' : 'discarded',
              };
            }
            return m;
          })
        );

        lastAgentTurnResultRef.current = {
          normText: normalizeEchoText(res.transcript || text),
          at: Date.now(),
          speechResponse: verifyErrorMsg || res.replyText,
          actions: verifiedSave ? res.actions : [],
          reviewItems: res.reviewItems,
          needsClarification: res.needsClarification,
          clarificationQuestion: res.clarificationQuestion,
        };

        // Keep live ElevenLabs agent informed about EVERY outcome so it never falls back to a generic greeting or claims an unconfirmed save
        if (isAgentConnectedRef.current && conversationApiRef.current) {
          try {
            if (res.actions.length > 0 && !verifiedSave) {
              conversationApiRef.current.sendContextualUpdate(
                `Sunio could not verify saving that record to the database (${verifyErrorMsg || 'verification failed'}). Tell the user it was NOT confirmed in Expenses/workspace yet and ask them to retry.`
              );
            } else if (res.actions.length > 0 && verifiedSave) {
              const savedSummary = res.actions.map((a) => a.summary).join(', ');
              conversationApiRef.current.sendContextualUpdate(
                `Sunio verified and saved to the database: ${savedSummary}. Confirm concisely to the user that it is now saved.`
              );
            } else if (res.reviewItems && res.reviewItems.length > 0) {
              const summaryList = res.reviewItems
                .map((d) => `${SECTION_LABELS[d.targetSection]}: ${d.label || 'Needs details'}`)
                .join('; ');
              const clarifyPart =
                res.needsClarification && res.clarificationQuestion
                  ? ` Also ask: ${res.clarificationQuestion}`
                  : '';
              conversationApiRef.current.sendContextualUpdate(
                `STAGED PREVIEW ONLY (savedToDatabase=false): ${summaryList}. Nothing is saved to the database yet — do NOT say Expense added, Reminder created, or Saved yet. Read back what you understood concisely and ask the user to say Confirm or tap Confirm & Save in the app.${clarifyPart}`
              );
            } else if (res.needsClarification && res.clarificationQuestion) {
              conversationApiRef.current.sendContextualUpdate(
                `Sunio did NOT save this record yet and requires missing info. Ask the user: ${res.clarificationQuestion}`
              );
            } else if (res.replyText) {
              conversationApiRef.current.sendContextualUpdate(
                `Sunio backend answer for the user: "${res.replyText}". Respond directly with this answer and do NOT repeat any greeting.`
              );
            }
          } catch {
            // ignore if session closed before contextual update
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to process request.';
        setAgentMessages((prev) =>
          prev.map((m) => (m.id === turnMsgId ? { ...m, processing: false } : m))
        );
        setAgentError(msg);
        if (isAgentConnectedRef.current && conversationApiRef.current) {
          try {
            conversationApiRef.current.sendContextualUpdate(
              `Sunio failed to save or process that request: "${msg}". Tell the user it was NOT saved and explain briefly.`
            );
          } catch {
            // ignore
          }
        }
      }
    },
    [notifyExecutedActions, onConversationUpdated, onDataMutated, onWorkspaceUpdates]
  );

  const invokeElevenLabsClientTool = useCallback(
    async (toolName: string, rawParams: unknown): Promise<string> => {
      const args =
        rawParams && typeof rawParams === 'object'
          ? (rawParams as Record<string, unknown>)
          : {};
      const candidateTranscript = (
        (typeof args.transcript === 'string' && args.transcript) ||
        (typeof args.text === 'string' && args.text) ||
        (typeof args.command === 'string' && args.command) ||
        (typeof args.utterance === 'string' && args.utterance) ||
        ''
      ).trim();

      if (candidateTranscript) {
        const norm = normalizeEchoText(candidateTranscript);
        const recent = lastAgentTurnResultRef.current;
        if (recent && recent.normText === norm && Date.now() - recent.at < 4500) {
          const savedToDatabase = recent.actions.length > 0;
          return JSON.stringify({
            ok: true,
            savedToDatabase,
            status: savedToDatabase
              ? 'SAVED_TO_DATABASE'
              : recent.reviewItems?.length
              ? 'PENDING_CONFIRMATION_NOT_SAVED_YET'
              : 'NO_ACTION_SAVED',
            pendingConfirmation: Boolean(recent.reviewItems && recent.reviewItems.length > 0),
            speechResponse: recent.speechResponse,
            needsClarification: recent.needsClarification,
            clarificationQuestion: recent.clarificationQuestion,
            pendingItems: (recent.reviewItems || []).map((d) => ({
              section: d.targetSection,
              label: d.label,
              amount: d.amount ?? null,
              quantity: d.quantity ?? null,
            })),
            actions: recent.actions.map((a) => ({
              section: a.targetSection,
              summary: a.summary,
            })),
          });
        }
      }

      const activeLang = latestLanguageRef.current;
      try {
        const res = await api.executeElevenLabsTool({
          toolName,
          arguments: args,
          transcript: candidateTranscript || undefined,
          conversationId: agentLinkedConvIdRef.current,
          language: activeLang,
          idempotencyKey: `el-tool-${agentSessionUuidRef.current || 'sess'}-${toolName}-${Math.floor(Date.now() / 4000)}`,
        });

        if (res.conversationId) {
          agentLinkedConvIdRef.current = res.conversationId;
        }

        if (res.actions.length > 0) {
          const refreshed = await onDataMutated();
          verifyRefreshedActions(res.actions, refreshed);
          onWorkspaceUpdates?.(res.workspaceUpdates);
        }

        if (res.conversationId && res.assistantMessageId) {
          const nowIso = new Date().toISOString();
          if (res.actions.length > 0 || res.reviewStatus === 'discarded') {
            await onConversationUpdated(res.conversationId);
            setAgentMessages((prev) =>
              prev.map((m) =>
                m.assistantMessageId === res.assistantMessageId ||
                (m.reviewStatus === 'pending' && m.conversationId === res.conversationId)
                  ? {
                      ...m,
                      actions: res.actions.length > 0 ? res.actions : m.actions,
                      reviewItems: [],
                      reviewStatus: res.actions.length > 0 ? 'confirmed' : 'discarded',
                      needsClarification: false,
                      clarificationQuestion: null,
                    }
                  : m
              )
            );
          } else {
            const syncedMsgs: ConversationMessage[] = [];
            if (res.userMessageId && res.transcript) {
              skipReplayVoiceMsgIdsRef.current.add(res.userMessageId);
              syncedMsgs.push({
                id: res.userMessageId,
                conversation_id: res.conversationId,
                role: 'user',
                source: 'voice',
                raw_text: res.transcript,
                transcript_language: activeLang,
                needs_clarification: false,
                clarification_question: null,
                actions: [],
                created_at: nowIso,
              });
            }
            syncedMsgs.push({
              id: res.assistantMessageId,
              conversation_id: res.conversationId,
              role: 'assistant',
              source: 'voice',
              raw_text: res.replyText,
              transcript_language: activeLang,
              needs_clarification: res.needsClarification,
              clarification_question: res.clarificationQuestion,
              actions: res.actions,
              review_items: res.reviewItems,
              review_status: res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
              feedback: null,
              created_at: nowIso,
            });
            await onConversationUpdated(res.conversationId, syncedMsgs);

            if (res.reviewItems && res.reviewItems.length > 0) {
              setAgentMessages((prev) => {
                const hasTurn = prev.some((m) => m.assistantMessageId === res.assistantMessageId);
                if (hasTurn) {
                  return prev.map((m) =>
                    m.assistantMessageId === res.assistantMessageId
                      ? {
                          ...m,
                          reviewItems: res.reviewItems,
                          reviewStatus: res.reviewStatus ?? 'pending',
                          needsClarification: res.needsClarification,
                          clarificationQuestion: res.clarificationQuestion,
                        }
                      : m
                  );
                }
                return [
                  ...prev,
                  {
                    id: `el-tool-${res.assistantMessageId}`,
                    role: 'user',
                    text: res.transcript || candidateTranscript || 'Voice action',
                    createdAt: nowIso,
                    reviewItems: res.reviewItems,
                    reviewStatus: res.reviewStatus ?? 'pending',
                    needsClarification: res.needsClarification,
                    clarificationQuestion: res.clarificationQuestion,
                    assistantMessageId: res.assistantMessageId,
                    conversationId: res.conversationId,
                  },
                ];
              });
            }
          }
        }

        if (res.actions.length > 0) {
          notifyExecutedActions(res.actions);
        }

        if (candidateTranscript) {
          lastAgentTurnResultRef.current = {
            normText: normalizeEchoText(candidateTranscript),
            at: Date.now(),
            speechResponse: res.speechResponse || res.replyText,
            actions: res.actions,
            reviewItems: res.reviewItems,
            needsClarification: res.needsClarification,
            clarificationQuestion: res.clarificationQuestion,
          };
        }

        const savedToDatabase = res.actions.length > 0;
        return JSON.stringify({
          ok: res.ok,
          savedToDatabase,
          status: savedToDatabase
            ? 'SAVED_TO_DATABASE'
            : res.reviewItems?.length
            ? 'PENDING_CONFIRMATION_NOT_SAVED_YET'
            : 'NO_ACTION_SAVED',
          pendingConfirmation: Boolean(res.reviewItems && res.reviewItems.length > 0),
          speechResponse: res.speechResponse || res.replyText,
          needsClarification: res.needsClarification,
          clarificationQuestion: res.clarificationQuestion,
          pendingItems: (res.reviewItems || []).map((d) => ({
            section: d.targetSection,
            label: d.label,
            amount: d.amount ?? null,
            quantity: d.quantity ?? null,
          })),
          actions: res.actions.map((a) => ({
            section: a.targetSection,
            summary: a.summary,
          })),
          data: res.data,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to execute action.';
        setAgentError(msg);
        return JSON.stringify({
          ok: false,
          savedToDatabase: false,
          status: 'FAILED',
          error: msg,
          speechResponse: `I could not complete that action: ${msg}`,
        });
      }
    },
    [notifyExecutedActions, onConversationUpdated, onDataMutated, onWorkspaceUpdates]
  );

  const agentClientTools = useMemo(
    () => ({
      process_user_command: (params: unknown) =>
        invokeElevenLabsClientTool('process_user_command', params),
      sunio_action: (params: unknown) =>
        invokeElevenLabsClientTool('process_user_command', params),
      create_expense: (params: unknown) =>
        invokeElevenLabsClientTool('create_expense', params),
      create_reminder: (params: unknown) =>
        invokeElevenLabsClientTool('create_reminder', params),
      add_grocery_item: (params: unknown) =>
        invokeElevenLabsClientTool('add_grocery_item', params),
      record_money_lent: (params: unknown) =>
        invokeElevenLabsClientTool('record_money_lent', params),
      record_repayment: (params: unknown) =>
        invokeElevenLabsClientTool('record_repayment', params),
      save_thought: (params: unknown) =>
        invokeElevenLabsClientTool('save_thought', params),
      correct_existing_action: (params: unknown) =>
        invokeElevenLabsClientTool('correct_existing_action', params),
      confirm_pending_action: (params: unknown) =>
        invokeElevenLabsClientTool('confirm_pending_action', params),
      confirm_pending_actions: (params: unknown) =>
        invokeElevenLabsClientTool('confirm_pending_actions', params),
      confirm_action: (params: unknown) =>
        invokeElevenLabsClientTool('confirm_action', params),
      discard_pending_action: (params: unknown) =>
        invokeElevenLabsClientTool('discard_pending_action', params),
      discard_pending_actions: (params: unknown) =>
        invokeElevenLabsClientTool('discard_pending_actions', params),
      cancel_action: (params: unknown) =>
        invokeElevenLabsClientTool('cancel_action', params),
      get_relevant_context: (params: unknown) =>
        invokeElevenLabsClientTool('get_relevant_context', params),
    }),
    [invokeElevenLabsClientTool]
  );

  const conversation = useConversation({
    clientTools: agentClientTools,
    onConnect: ({ conversationId: elConvId }) => {
      agentHasConnectedThisAttemptRef.current = true;
      agentFallbackWebSocketRef.current = null;
      isAgentConnectedRef.current = true;
      agentSessionUuidRef.current = elConvId || agentSessionUuidRef.current;
      setIsAgentStarting(false);
      setAgentError(null);
      setAgentPanelOpen(true);
      try {
        const tz =
          typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
        conversationApiRef.current?.sendContextualUpdate(
          `Active Sunio session context: Language=${latestLanguageRef.current}, Currency=${latestCurrencyRef.current}, Timezone=${tz}. Route user commands directly via Sunio tools and contextual updates. Never repeat generic onboarding greetings after a user utterance.`
        );
      } catch {
        // ignore priming error if closing
      }
    },
    onDisconnect: (details) => {
      isAgentConnectedRef.current = false;
      clearAgentDuckingTimer();
      setDuckingState(false);
      setUserAgentMicMuted(false);
      setAgentAudioLevel(0);

      // If WebRTC failed on initial handshake, automatically fall back once to signedUrl WebSocket
      const pendingFallback = agentFallbackWebSocketRef.current;
      if (
        details.reason === 'error' &&
        !agentHasConnectedThisAttemptRef.current &&
        pendingFallback &&
        pendingFallback.gen === agentSessionGenRef.current
      ) {
        agentFallbackWebSocketRef.current = null;
        setIsAgentStarting(true);
        try {
          conversationApiRef.current?.startSession({
            signedUrl: pendingFallback.signedUrl,
            connectionType: 'websocket',
            overrides: {
              tts: {
                voiceId: pendingFallback.voiceId,
              },
            },
          });
          return;
        } catch {
          // fall through to fresh session retry or error
        }
      }

      if (
        details.reason === 'error' &&
        !agentHasConnectedThisAttemptRef.current &&
        agentUsedCachedCredRef.current &&
        !agentRetriedFreshCredRef.current
      ) {
        agentRetriedFreshCredRef.current = true;
        const retryGen = agentSessionGenRef.current;
        setIsAgentStarting(true);
        void api
          .createElevenLabsSession(true)
          .then((freshSession) => {
            if (agentSessionGenRef.current !== retryGen) return;
            agentUsedCachedCredRef.current = false;
            conversationApiRef.current?.startSession({
              signedUrl: freshSession.signedUrl,
              connectionType: 'websocket',
              overrides: {
                tts: {
                  voiceId: freshSession.voiceId,
                },
              },
            });
          })
          .catch((refreshErr: unknown) => {
            if (agentSessionGenRef.current !== retryGen) return;
            setIsAgentStarting(false);
            setAgentError(
              refreshErr instanceof Error
                ? refreshErr.message
                : 'Sunio Agent disconnected unexpectedly.'
            );
          });
        return;
      }

      setIsAgentStarting(false);
      if (details.reason === 'error') {
        setAgentError(
          details.message ||
            details.closeReason ||
            'Sunio Agent disconnected unexpectedly.'
        );
      }
    },
    onError: (message) => {
      const pendingFallback = agentFallbackWebSocketRef.current;
      if (
        !agentHasConnectedThisAttemptRef.current &&
        pendingFallback &&
        pendingFallback.gen === agentSessionGenRef.current
      ) {
        // Let onDisconnect trigger the single WebSocket fallback without flashing an error
        return;
      }
      isAgentConnectedRef.current = false;
      clearAgentDuckingTimer();
      setDuckingState(false);
      setIsAgentStarting(false);
      setAgentAudioLevel(0);
      setAgentError(message || 'Sunio Agent conversation encountered an error.');
    },
    onModeChange: ({ mode }) => {
      clearAgentDuckingTimer();
      if (mode === 'speaking') {
        // Temporarily mute mic capture while agent audio plays so it cannot record itself
        setDuckingState(true);
      } else {
        lastAgentSpeakingEndAtRef.current = Date.now();
        agentDuckingTimerRef.current = setTimeout(() => {
          setDuckingState(false);
        }, AGENT_POST_SPEECH_MUTE_TAIL_MS);
      }
    },
    onInterruption: () => {
      clearAgentDuckingTimer();
      lastAgentSpeakingEndAtRef.current = Date.now();
      agentDuckingTimerRef.current = setTimeout(() => {
        setDuckingState(false);
      }, 220);
    },
    onMessage: (payload) => {
      const rawMessage = payload.message?.trim();
      if (!rawMessage) return;

      // Never save or process the agent's own spoken replies as user actions
      if (payload.role !== 'user' || payload.source === 'ai') {
        const cleanedText = stripAgentStageDirections(rawMessage);
        if (!cleanedText) return;

        const norm = normalizeEchoText(cleanedText);
        if (norm) {
          recentAgentUtterancesRef.current = [
            ...recentAgentUtterancesRef.current.slice(-6),
            { text: norm, at: Date.now() },
          ];
        }
        const agentRowId =
          typeof payload.event_id === 'number'
            ? `el-agent-${payload.event_id}`
            : `el-agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setAgentMessages((prev) => {
          if (
            typeof payload.event_id === 'number' &&
            prev.some((m) => m.role === 'agent' && m.id === agentRowId)
          ) {
            return prev;
          }
          return [
            ...prev,
            {
              id: agentRowId,
              role: 'agent',
              text: cleanedText,
              createdAt: new Date().toISOString(),
            },
          ];
        });
        return;
      }

      const text = rawMessage;

      const eventKey =
        typeof payload.event_id === 'number'
          ? `evt:${payload.event_id}`
          : `txt:${normalizeEchoText(text)}:${Math.floor(Date.now() / 1500)}`;

      if (processedAgentEventsRef.current.has(eventKey)) {
        return;
      }
      if (isLikelyAgentEcho(text)) {
        return;
      }
      processedAgentEventsRef.current.add(eventKey);

      const turnMsgId =
        typeof payload.event_id === 'number'
          ? `el-user-${payload.event_id}`
          : `el-user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      setAgentMessages((prev) => [
        ...prev,
        {
          id: turnMsgId,
          role: 'user',
          text,
          createdAt: new Date().toISOString(),
          processing: true,
        },
      ]);

      const sessionSeed =
        agentSessionUuidRef.current || conversationApiRef.current?.getId?.() || 'el-session';
      const idempotencyKey = `el-${sessionSeed}-${eventKey}`;

      agentActionQueueRef.current = agentActionQueueRef.current
        .catch(() => {})
        .then(() =>
          processAgentUserTranscript({
            turnMsgId,
            text,
            idempotencyKey,
          })
        );
    },
  });

  conversationApiRef.current = conversation;

  const isAgentConnecting = isAgentStarting || conversation.status === 'connecting';
  const isAgentConnected = conversation.status === 'connected';
  const isAgentActive = isAgentConnecting || isAgentConnected;

  useEffect(() => {
    onSetAgentMicMuted(isAgentActive && (userAgentMicMuted || agentSpeakingDucking));
  }, [agentSpeakingDucking, isAgentActive, onSetAgentMicMuted, userAgentMicMuted]);

  useEffect(() => {
    agentEndSessionRef.current = () => {
      isAgentConnectedRef.current = false;
      clearAgentDuckingTimer();
      setDuckingState(false);
      setUserAgentMicMuted(false);
      try {
        conversation.endSession();
      } catch {
        // ignore cleanup errors
      }
    };
  }, [clearAgentDuckingTimer, conversation, setDuckingState]);

  useEffect(() => {
    return () => {
      agentSessionGenRef.current += 1;
      agentEndSessionRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!isAgentConnected) {
      setAgentAudioLevel(0);
      return undefined;
    }
    let rafId = 0;
    const sampleVolume = () => {
      const level = Math.max(
        conversation.getInputVolume(),
        conversation.getOutputVolume()
      );
      setAgentAudioLevel(Math.min(1, level * 1.45));
      rafId = requestAnimationFrame(sampleVolume);
    };
    rafId = requestAnimationFrame(sampleVolume);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [conversation, isAgentConnected]);

  const cleanupAudioHardware = useCallback(() => {
    isListeningActiveRef.current = false;
    if (mediaStartTimerRef.current) {
      clearTimeout(mediaStartTimerRef.current);
      mediaStartTimerRef.current = null;
    }
    if (silenceMonitorRef.current) {
      clearInterval(silenceMonitorRef.current);
      silenceMonitorRef.current = null;
    }
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = 0;
    }
    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;

    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }

    if (transcribeFallbackRef.current) {
      transcribeFallbackRef.current.stop();
      transcribeFallbackRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    setAudioLevel(0);
    setVadPhase('ready');
  }, []);

  useEffect(() => {
    return () => {
      cleanupAudioHardware();
    };
  }, [cleanupAudioHardware]);

  useEffect(() => {
    const prevId = prevConversationIdRef.current;
    prevConversationIdRef.current = conversationId;
    // Only reset when explicitly switching from an existing conversation back to New Conversation,
    // never when pendingUserTurn clears after a failed submission on a fresh screen.
    if (
      prevId !== null &&
      conversationId === null &&
      messages.length === 0 &&
      !pendingUserTurn &&
      !isListeningActiveRef.current &&
      !isSubmittingDictateRef.current
    ) {
      setOrbState('idle');
      setErrorMessage(null);
      setLiveTranscript('');
      committedTranscriptRef.current = '';
      liveTranscriptRef.current = '';
      setIsEditingTranscript(false);
    }
  }, [conversationId, messages.length, pendingUserTurn]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setStageHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(measure);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    if (orbState !== 'understanding') {
      setThinkingStepIdx(0);
      setDocStageIdx(0);
      return undefined;
    }
    const timer = setInterval(() => {
      setThinkingStepIdx((prev) => Math.min(prev + 1, 4));
      setDocStageIdx((prev) => Math.min(prev + 1, 4));
    }, 650);
    return () => clearInterval(timer);
  }, [orbState]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, agentMessages.length, pendingUserTurn, orbState, liveTranscript]);

  useEffect(() => {
    if (orbState === 'listening') return;
    for (const m of messages) {
      revealedMsgIdsRef.current.add(m.id);
    }
  }, [messages, orbState]);

  const activeConversationJob = useMemo(() => {
    const running = backgroundJobs.filter(
      (j) => j.status !== 'completed' && j.status !== 'failed'
    );
    if (running.length === 0) return null;
    if (conversationId !== null) {
      return running.find((j) => j.conversation_id === conversationId) ?? null;
    }
    return running[0] ?? null;
  }, [backgroundJobs, conversationId]);

  const otherActiveJobs = useMemo(
    () =>
      backgroundJobs.filter(
        (j) =>
          j.status !== 'completed' &&
          j.status !== 'failed' &&
          j.id !== activeConversationJob?.id
      ),
    [activeConversationJob?.id, backgroundJobs]
  );

  const documentProgressSteps = useMemo(() => {
    const isUploading = uploadProgress !== null && uploadProgress < 100;
    const uploadLabel = isUploading
      ? `Uploading document bytes (${uploadProgress}%)`
      : 'Uploading document bytes';
    const jobStatus = activeConversationJob?.status;
    const stages = [
      uploadLabel,
      'Reading pages and tables',
      'Understanding content & categories',
      'Preparing confirmation preview',
    ];
    let activeIdx = 0;
    if (isUploading) {
      activeIdx = 0;
    } else if (jobStatus === 'queued' || jobStatus === 'reading') {
      activeIdx = 1;
    } else if (jobStatus === 'understanding') {
      activeIdx = 2;
    } else if (jobStatus === 'processing') {
      activeIdx = 3;
    } else {
      activeIdx = 1;
    }
    return stages.map((content, idx) => ({
      content,
      status: idx < activeIdx ? 'completed' : idx === activeIdx ? 'in_progress' : 'pending',
    }));
  }, [activeConversationJob?.status, uploadProgress]);

  const liveProcessSteps: ProcessTraceStep[] = useMemo(() => {
    const raw = (pendingUserTurn?.text || '').trim();
    const preview = raw.length > 46 ? `${raw.slice(0, 43)}...` : raw;
    const parsedPreview = parseLiveUtteranceDeterministically(raw);

    const steps: string[] = [];

    if (pendingUserTurn?.hasAudio && !preview) {
      steps.push('Transcribing captured voice recording');
    } else if (preview) {
      steps.push(`Reading ${pendingUserTurn?.source || 'text'} request: "${preview}"`);
    } else {
      steps.push('Reading request');
    }

    if (/\b(actually|nahi|sorry|wait|oops|change|instead|make it|update)\b/i.test(raw)) {
      steps.push('Resolving speech corrections before preview');
    }

    if (parsedPreview.items.length > 0) {
      const labels = parsedPreview.items.map((i) => i.label).slice(0, 3).join(', ');
      const curSym = formatCurrencyLabel(currency);
      const total =
        parsedPreview.runningExpenseTotal > 0
          ? ` (${curSym} ${parsedPreview.runningExpenseTotal.toFixed(0)})`
          : parsedPreview.runningLentTotal > 0
          ? ` (${curSym} ${parsedPreview.runningLentTotal.toFixed(0)})`
          : '';
      steps.push(`Calculating amounts for ${labels}${total}`);
    } else if (parsedPreview.mathPreview) {
      steps.push(`Calculating ${parsedPreview.mathPreview}`);
    }

    if (/\b(remind|reminder|yaad|kal|tomorrow|baje|alarm|am|pm|schedule)\b/i.test(raw)) {
      const tz =
        typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'local time';
      steps.push(`Parsing reminder time in ${tz}`);
    }

    if (/\b(grocery|groceries|sabzi|aloo|tamatar|pyaz|matar|milk|bread|eggs|list|buy|need|lena hai|daal dena|dal dena)\b/i.test(raw)) {
      steps.push('Organizing grocery items');
    }

    if (/\b(udhaar|udhar|lent|lend|borrowed|diya|diye|repaid|wapas)\b/i.test(raw)) {
      steps.push('Checking money lent records');
    }

    if (steps.length < 2) {
      steps.push('Checking saved records & context');
    }

    steps.push('Preparing confirmation preview');

    return steps.map((content, idx) => ({
      content,
      status:
        idx < thinkingStepIdx
          ? 'completed'
          : idx === thinkingStepIdx
          ? 'in_progress'
          : 'pending',
    }));
  }, [
    currency,
    pendingUserTurn?.hasAudio,
    pendingUserTurn?.source,
    pendingUserTurn?.text,
    thinkingStepIdx,
  ]);

  const submitToAssistant = useCallback(
    async (opts: {
      text?: string;
      audioBase64?: string;
      audioMimeType?: string;
      source: 'voice' | 'text';
    }) => {
      const isVoiceTurn = opts.source === 'voice';
      if (isVoiceTurn && isSubmittingDictateRef.current) {
        return;
      }

      const preservedVoiceText =
        opts.text?.trim() || (liveTranscriptRef.current || liveTranscript).trim();
      const preservedTypedText = typedInputRef.current;
      const displayText =
        opts.text?.trim() || (opts.audioBase64 ? 'Transcribing voice message...' : '');

      if (isVoiceTurn) {
        isSubmittingDictateRef.current = true;
        setIsSubmittingDictate(true);
      } else {
        setTypedInput('');
      }

      setCustomCalcSteps(null);
      setEditingCalcStepId(null);
      setErrorMessage(null);
      setPendingUserTurn({
        text: displayText,
        source: opts.source,
        hasAudio: Boolean(opts.audioBase64),
      });
      setOrbState('understanding');

      try {
        const res = await api.processCommand({
          text: opts.text?.trim() || undefined,
          audioBase64: opts.audioBase64,
          audioMimeType: opts.audioMimeType,
          source: opts.source,
          conversationId,
          language,
          timezone:
            typeof Intl !== 'undefined'
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : 'UTC',
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
          idempotencyKey: makeIdempotencyKey(),
        });

        const nowIso = new Date().toISOString();
        const userMsg: ConversationMessage = {
          id: res.userMessageId,
          conversation_id: res.conversationId,
          role: 'user',
          source: opts.source,
          raw_text: res.transcript || displayText,
          transcript_language: language,
          needs_clarification: false,
          clarification_question: null,
          actions: [],
          created_at: nowIso,
        };
        const assistantMsg: ConversationMessage = {
          id: res.assistantMessageId,
          conversation_id: res.conversationId,
          role: 'assistant',
          source: opts.source,
          raw_text: res.replyText,
          transcript_language: language,
          needs_clarification: res.needsClarification,
          clarification_question: res.clarificationQuestion,
          actions: res.actions,
          trace_steps: res.processSteps,
          reasoning: res.reasoning,
          thinking_ms: res.thinkingMs,
          feedback: null,
          review_items: res.reviewItems,
          review_status: res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
          document_status: res.documentStatus,
          created_at: nowIso,
        };

        if (
          isVoiceTurn &&
          userMsg.raw_text.trim() === displayText.trim() &&
          displayText !== 'Transcribing voice message...'
        ) {
          skipReplayVoiceMsgIdsRef.current.add(res.userMessageId);
        }

        let refreshFailed = false;
        if (res.actions.length > 0) {
          try {
            const refreshed = await onDataMutated();
            verifyRefreshedActions(res.actions, refreshed);
            onWorkspaceUpdates?.(res.workspaceUpdates);
            notifyExecutedActions(res.actions);
          } catch (refreshErr: unknown) {
            refreshFailed = true;
            const refreshMsg =
              refreshErr instanceof Error
                ? refreshErr.message
                : 'Failed to verify saved record in workspace lists.';
            setErrorMessage(refreshMsg);
          }
        }

        if ((res.actions.length > 0 && !refreshFailed) || res.reviewStatus === 'discarded') {
          await onConversationUpdated(res.conversationId);
        } else {
          await onConversationUpdated(res.conversationId, [userMsg, assistantMsg]);
        }

        // Reset Dictate / composer state ONLY after confirmed backend processing & DB save
        setTypedInput('');
        setLiveTranscript('');
        committedTranscriptRef.current = '';
        liveTranscriptRef.current = '';
        setIsEditingTranscript(false);
        setSpeechNotice(null);
        setPendingUserTurn(null);
        setOrbState('completed');

        setTimeout(() => {
          setOrbState((curr) => (curr === 'completed' ? 'idle' : curr));
        }, 900);
      } catch (err: unknown) {
        setUploadProgress(null);
        const msg = err instanceof Error ? err.message : 'Unable to process request.';
        setPendingUserTurn(null);
        setErrorMessage(msg);

        if (isVoiceTurn) {
          // Keep the spoken transcript visible & editable inside Dictate so user never loses text on failure
          liveTranscriptRef.current = preservedVoiceText;
          committedTranscriptRef.current = preservedVoiceText;
          setLiveTranscript(preservedVoiceText);
          setIsEditingTranscript(true);
          setOrbState('listening');
        } else {
          if (!typedInputRef.current.trim() && preservedTypedText.trim()) {
            setTypedInput(preservedTypedText);
          }
          setOrbState('idle');
        }
      } finally {
        if (isVoiceTurn) {
          isSubmittingDictateRef.current = false;
          setIsSubmittingDictate(false);
        }
      }
    },
    [
      conversationId,
      language,
      liveTranscript,
      notifyExecutedActions,
      onConversationUpdated,
      onDataMutated,
      onWorkspaceUpdates,
    ]
  );

  const handleCopyMessage = useCallback((msgId: number, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedMsgId(msgId);
    setTimeout(() => {
      setCopiedMsgId((curr) => (curr === msgId ? null : curr));
    }, 2000);
  }, []);

  const handleToggleFeedback = useCallback(
    async (msg: ConversationMessage, kind: 'like' | 'dislike') => {
      const current = feedbackOverrides[msg.id] !== undefined ? feedbackOverrides[msg.id] : (msg.feedback ?? null);
      const next: MessageFeedback = current === kind ? null : kind;
      setFeedbackOverrides((prev) => ({ ...prev, [msg.id]: next }));
      try {
        await api.setMessageFeedback(msg.id, next);
      } catch {
        // revert silently if network fails
        setFeedbackOverrides((prev) => ({ ...prev, [msg.id]: current }));
      }
    },
    [feedbackOverrides]
  );

  const handleConfirmEditUserMessage = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!editingUserMsg || !conversationId) return;
      const nextText = editUserMsgDraft.trim();
      if (!nextText) return;

      const targetUserId = editingUserMsg.id;
      const targetSource = editingUserMsg.source === 'voice' ? 'voice' : 'text';
      setEditingUserMsg(null);
      setErrorMessage(null);
      setPendingUserTurn({
        text: nextText,
        source: targetSource,
      });
      setOrbState('understanding');

      try {
        const res = await api.editConversationTurn(conversationId, {
          userMessageId: targetUserId,
          newText: nextText,
          language,
          timezone:
            typeof Intl !== 'undefined'
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : 'UTC',
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
          idempotencyKey: makeIdempotencyKey(),
        });
        const nowIso = new Date().toISOString();
        const userMsg: ConversationMessage = {
          id: res.userMessageId,
          conversation_id: res.conversationId,
          role: 'user',
          source: targetSource,
          raw_text: res.transcript || nextText,
          transcript_language: language,
          needs_clarification: false,
          clarification_question: null,
          actions: [],
          created_at: nowIso,
        };
        const assistantMsg: ConversationMessage = {
          id: res.assistantMessageId,
          conversation_id: res.conversationId,
          role: 'assistant',
          source: targetSource,
          raw_text: res.replyText,
          transcript_language: language,
          needs_clarification: res.needsClarification,
          clarification_question: res.clarificationQuestion,
          actions: res.actions,
          review_items: res.reviewItems,
          review_status: res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
          trace_steps: res.processSteps,
          reasoning: res.reasoning,
          thinking_ms: res.thinkingMs,
          feedback: null,
          created_at: nowIso,
        };
        if (res.actions.length > 0) {
          onWorkspaceUpdates?.(res.workspaceUpdates);
        }
        await onConversationUpdated(res.conversationId, [userMsg, assistantMsg], targetUserId);
        setPendingUserTurn(null);
        setOrbState('completed');
        try {
          await onDataMutated();
        } catch (refreshErr: unknown) {
          setErrorMessage(
            refreshErr instanceof Error ? refreshErr.message : 'Failed to refresh workspace lists.'
          );
        }
        setTimeout(() => {
          setOrbState((curr) => (curr === 'completed' ? 'idle' : curr));
        }, 900);
      } catch (err: unknown) {
        setPendingUserTurn(null);
        setErrorMessage(err instanceof Error ? err.message : 'Failed to edit message.');
        setOrbState('idle');
      }
    },
    [
      conversationId,
      editUserMsgDraft,
      editingUserMsg,
      language,
      onConversationUpdated,
      onDataMutated,
      onWorkspaceUpdates,
    ]
  );

  const handleRetryAssistantMessage = useCallback(
    async (assistantMsgIndex: number, assistantMsgId: number) => {
      if (!conversationId || orbState === 'understanding') return;
      let precedingUserMsg: ConversationMessage | null = null;
      for (let i = assistantMsgIndex - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
          precedingUserMsg = messages[i];
          break;
        }
      }
      if (!precedingUserMsg) return;

      const targetSource = precedingUserMsg.source === 'voice' ? 'voice' : 'text';
      setRetryingMsgId(assistantMsgId);
      setErrorMessage(null);
      setPendingUserTurn({
        text: precedingUserMsg.raw_text,
        source: targetSource,
      });
      setOrbState('understanding');

      try {
        const res = await api.editConversationTurn(conversationId, {
          userMessageId: precedingUserMsg.id,
          newText: precedingUserMsg.raw_text,
          language,
          timezone:
            typeof Intl !== 'undefined'
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : 'UTC',
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
          idempotencyKey: makeIdempotencyKey(),
        });
        const nowIso = new Date().toISOString();
        const userMsg: ConversationMessage = {
          id: res.userMessageId,
          conversation_id: res.conversationId,
          role: 'user',
          source: targetSource,
          raw_text: res.transcript || precedingUserMsg.raw_text,
          transcript_language: language,
          needs_clarification: false,
          clarification_question: null,
          actions: [],
          created_at: nowIso,
        };
        const assistantMsg: ConversationMessage = {
          id: res.assistantMessageId,
          conversation_id: res.conversationId,
          role: 'assistant',
          source: targetSource,
          raw_text: res.replyText,
          transcript_language: language,
          needs_clarification: res.needsClarification,
          clarification_question: res.clarificationQuestion,
          actions: res.actions,
          review_items: res.reviewItems,
          review_status: res.reviewStatus ?? (res.reviewItems?.length ? 'pending' : null),
          trace_steps: res.processSteps,
          reasoning: res.reasoning,
          thinking_ms: res.thinkingMs,
          feedback: null,
          created_at: nowIso,
        };
        if (res.actions.length > 0) {
          onWorkspaceUpdates?.(res.workspaceUpdates);
        }
        await onConversationUpdated(res.conversationId, [userMsg, assistantMsg], precedingUserMsg.id);
        setPendingUserTurn(null);
        setOrbState('completed');
        try {
          await onDataMutated();
        } catch (refreshErr: unknown) {
          setErrorMessage(
            refreshErr instanceof Error ? refreshErr.message : 'Failed to refresh workspace lists.'
          );
        }
        setTimeout(() => {
          setOrbState((curr) => (curr === 'completed' ? 'idle' : curr));
        }, 900);
      } catch (err: unknown) {
        setPendingUserTurn(null);
        setErrorMessage(err instanceof Error ? err.message : 'Failed to retry response.');
        setOrbState('idle');
      } finally {
        setRetryingMsgId(null);
      }
    },
    [
      conversationId,
      language,
      messages,
      onConversationUpdated,
      onDataMutated,
      onWorkspaceUpdates,
      orbState,
    ]
  );

  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(new Error('Failed to encode audio.'));
      reader.readAsDataURL(blob);
    });

  const stopListening = useCallback(
    async (mode: 'submit' | 'edit' | 'cancel') => {
      const recorder = mediaRecorderRef.current;

      if (mode === 'cancel') {
        isStoppingListeningRef.current = false;
        cleanupAudioHardware();
        setLiveTranscript('');
        committedTranscriptRef.current = '';
        liveTranscriptRef.current = '';
        setSpeechNotice(null);
        setIsEditingTranscript(false);
        setOrbState('idle');
        return;
      }

      if (isStoppingListeningRef.current || isSubmittingDictateRef.current) {
        return;
      }
      isStoppingListeningRef.current = true;

      try {
        const preStopTranscript = (liveTranscriptRef.current || liveTranscript).trim();
        isListeningActiveRef.current = false;
        if (silenceMonitorRef.current) {
          clearInterval(silenceMonitorRef.current);
          silenceMonitorRef.current = null;
        }

        let capturedBlob: Blob | null = null;
        if (recorder && recorder.state !== 'inactive') {
          capturedBlob = await new Promise<Blob | null>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              if (audioChunksRef.current.length > 0) {
                resolve(
                  new Blob(audioChunksRef.current, {
                    type: recorder.mimeType || 'audio/webm',
                  })
                );
              } else {
                resolve(null);
              }
            };
            const timer = setTimeout(finish, 1000);
            recorder.onstop = () => {
              clearTimeout(timer);
              finish();
            };
            try {
              if (typeof recorder.requestData === 'function') {
                recorder.requestData();
              }
              recorder.stop();
            } catch {
              clearTimeout(timer);
              finish();
            }
          });
        }

        cleanupAudioHardware();
        const textToSend = (
          liveTranscriptRef.current ||
          liveTranscript ||
          preStopTranscript
        ).trim();
        if (textToSend && liveTranscriptRef.current.trim() !== textToSend) {
          liveTranscriptRef.current = textToSend;
          setLiveTranscript(textToSend);
        }

        const baseAudioMime =
          ((capturedBlob?.type || 'audio/webm').split(';')[0].trim()) || 'audio/webm';

        if (mode === 'edit') {
          setIsEditingTranscript(true);
          if (!textToSend && capturedBlob && capturedBlob.size > 250) {
            setIsTranscribingEdit(true);
            try {
              const audioBase64 = await blobToBase64(capturedBlob);
              const res = await api.transcribeAudio({
                audioBase64,
                audioMimeType: baseAudioMime,
                language,
              });
              if (res.transcript) {
                liveTranscriptRef.current = res.transcript;
                committedTranscriptRef.current = res.transcript;
                setLiveTranscript(res.transcript);
              }
            } catch (err: unknown) {
              setErrorMessage(
                err instanceof Error ? err.message : 'Unable to transcribe audio.'
              );
            } finally {
              setIsTranscribingEdit(false);
            }
          }
          return;
        }

        if (textToSend) {
          await submitToAssistant({ text: textToSend, source: 'voice' });
          return;
        }

        if (capturedBlob && capturedBlob.size > 250) {
          const audioBase64 = await blobToBase64(capturedBlob);
          await submitToAssistant({
            audioBase64,
            audioMimeType: baseAudioMime,
            source: 'voice',
          });
          return;
        }

        setErrorMessage('No speech detected. Tap Dictate and try again, or type below.');
        setOrbState('idle');
      } finally {
        isStoppingListeningRef.current = false;
      }
    },
    [cleanupAudioHardware, language, liveTranscript, submitToAssistant]
  );

  const stopListeningRef = useRef(stopListening);
  useEffect(() => {
    stopListeningRef.current = stopListening;
  }, [stopListening]);

  // Capture Enter / Escape anywhere during active Dictate listening regardless of focus target
  useEffect(() => {
    if (orbState !== 'listening' || isEditingTranscript || editingUserMsg) {
      return undefined;
    }
    const onGlobalDictateKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void stopListeningRef.current('cancel');
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        if (editingCalcStepIdRef.current) {
          return;
        }
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLTextAreaElement &&
          activeEl.dataset.composerTextarea === 'true' &&
          typedInputRef.current.trim().length > 0
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void stopListeningRef.current('submit');
      }
    };
    window.addEventListener('keydown', onGlobalDictateKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onGlobalDictateKeyDown, true);
    };
  }, [editingUserMsg, isEditingTranscript, orbState]);

  const startListening = useCallback(async () => {
    setErrorMessage(null);
    setSpeechNotice(null);
    setLiveTranscript('');
    committedTranscriptRef.current = '';
    liveTranscriptRef.current = '';
    setIsEditingTranscript(false);
    isStoppingListeningRef.current = false;
    isSubmittingDictateRef.current = false;
    setIsSubmittingDictate(false);
    audioChunksRef.current = [];
    hasSpokenRef.current = false;
    firstVoiceAtRef.current = 0;
    lastVoiceActivityAtRef.current = Date.now();
    isListeningActiveRef.current = true;
    setVadPhase('ready');
    setOrbState('listening');

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    let fatalSpeechError = false;
    let mediaCaptureStarted = false;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // Synchronously pre-create and resume AudioContext inside user pointer gesture so tap #1 never gets suspended
    let preWarmedCtx: AudioContext | null = null;
    if (AudioCtx) {
      try {
        preWarmedCtx = new AudioCtx();
        audioCtxRef.current = preWarmedCtx;
        if (preWarmedCtx.state === 'suspended') {
          void preWarmedCtx.resume();
        }
      } catch {
        preWarmedCtx = null;
      }
    }

    const ensureTranscribeFallback = (stream: MediaStream) => {
      if (transcribeFallbackRef.current || !isListeningActiveRef.current) return;
      if (!websocketSupported) {
        setSpeechNotice((curr) =>
          curr || 'Live captions unavailable here. Speak freely — audio will be processed on Finish, or type below.'
        );
        return;
      }
      const sttClient = new LiveTranscribeFallbackClient();
      sttClient.start({
        stream,
        language,
        onTranscript: (text, isFullTranscript) => {
          const nowMs = Date.now();
          if (!hasSpokenRef.current) firstVoiceAtRef.current = nowMs;
          hasSpokenRef.current = true;
          lastVoiceActivityAtRef.current = nowMs;
          setVadPhase('speaking');
          setSpeechNotice(null);
          const next = isFullTranscript
            ? text.replace(/\s+/g, ' ').trim()
            : `${liveTranscriptRef.current} ${text}`.replace(/\s+/g, ' ').trim();
          liveTranscriptRef.current = next;
          setLiveTranscript(next);
        },
        onError: () => {
          setSpeechNotice((curr) =>
            curr || 'Live captions unavailable here. Speak freely — audio will be processed on Finish, or type below.'
          );
        },
      });
      transcribeFallbackRef.current = sttClient;
    };

    const beginMediaCapture = async () => {
      if (mediaCaptureStarted || !isListeningActiveRef.current) return;
      mediaCaptureStarted = true;
      if (mediaStartTimerRef.current) {
        clearTimeout(mediaStartTimerRef.current);
        mediaStartTimerRef.current = null;
      }

      try {
        const stream = await requestMicrophoneStreamWithEchoCancellation();
        if (!isListeningActiveRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        mediaStreamRef.current = stream;

        const activeAudioCtx = preWarmedCtx || (AudioCtx ? new AudioCtx() : null);
        if (activeAudioCtx) {
          audioCtxRef.current = activeAudioCtx;
          if (activeAudioCtx.state === 'suspended') {
            void activeAudioCtx.resume();
          }
          const source = activeAudioCtx.createMediaStreamSource(stream);
          const analyser = activeAudioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.frequencyBinCount);

          const updateMeter = () => {
            analyser.getByteTimeDomainData(dataArray);
            let sumSq = 0;
            for (let i = 0; i < dataArray.length; i++) {
              const norm = (dataArray[i] - 128) / 128;
              sumSq += norm * norm;
            }
            const rms = Math.sqrt(sumSq / dataArray.length);
            const scaled = Math.min(1, rms * 4.5);
            setAudioLevel(scaled);

            if (rms > 0.022) {
              const nowMs = Date.now();
              if (!hasSpokenRef.current) {
                firstVoiceAtRef.current = nowMs;
              }
              hasSpokenRef.current = true;
              lastVoiceActivityAtRef.current = nowMs;
              setVadPhase('speaking');
            } else if (hasSpokenRef.current && Date.now() - lastVoiceActivityAtRef.current > 1500) {
              setVadPhase('paused');
            }

            levelRafRef.current = requestAnimationFrame(updateMeter);
          };
          levelRafRef.current = requestAnimationFrame(updateMeter);
        }

        if (typeof MediaRecorder !== 'undefined') {
          const preferredTypes = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/ogg;codecs=opus',
            'audio/mp4;codecs=mp4a.40.2',
            'audio/mp4',
          ];
          const chosenMime =
            typeof MediaRecorder.isTypeSupported === 'function'
              ? preferredTypes.find((t) => MediaRecorder.isTypeSupported(t))
              : undefined;
          const recorder = chosenMime
            ? new MediaRecorder(stream, { mimeType: chosenMime })
            : new MediaRecorder(stream);
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              audioChunksRef.current.push(e.data);
            }
          };
          recorder.start(250);
          mediaRecorderRef.current = recorder;
        }

        // Start real-time WebSocket transcription fallback when browser SpeechRecognition is unavailable or failed
        if (!SpeechRec || fatalSpeechError) {
          ensureTranscribeFallback(stream);
        }

        // Extended post-speech silence VAD monitor (10s after last speech)
        // Also attaches cloud STT fallback / inline typing option if browser speech captions stay empty after ~2.4s of voice.
        silenceMonitorRef.current = setInterval(() => {
          if (!isListeningActiveRef.current || !hasSpokenRef.current) return;
          const nowMs = Date.now();
          if (
            !liveTranscriptRef.current.trim() &&
            firstVoiceAtRef.current > 0 &&
            nowMs - firstVoiceAtRef.current >= 2400
          ) {
            if (mediaStreamRef.current && !transcribeFallbackRef.current) {
              ensureTranscribeFallback(mediaStreamRef.current);
            }
            setSpeechNotice((curr) =>
              curr || 'Live browser captions are unavailable here. Speak freely or type below.'
            );
          }
          if (nowMs - lastVoiceActivityAtRef.current >= SILENCE_AUTO_FINISH_MS) {
            void stopListeningRef.current('submit');
          }
        }, 600);
      } catch {
        cleanupAudioHardware();
        setErrorMessage('Microphone access was denied. You can type your request below.');
        setOrbState('idle');
      }
    };

    let coldSpeechRetries = 0;

    const mountRecognition = () => {
      if (!SpeechRec || !isListeningActiveRef.current || fatalSpeechError) return;
      const rec = new SpeechRec();
      rec.lang = getSpeechLocale(language);
      rec.continuous = true;
      rec.interimResults = true;
      let sessionFinals = '';

      rec.onstart = () => {
        void beginMediaCapture();
      };

      rec.onresult = (event) => {
        const nowMs = Date.now();
        if (!hasSpokenRef.current) {
          firstVoiceAtRef.current = nowMs;
        }
        hasSpokenRef.current = true;
        lastVoiceActivityAtRef.current = nowMs;
        setVadPhase('speaking');
        setSpeechNotice(null);

        let interim = '';
        let finals = '';
        for (let i = 0; i < event.results.length; i++) {
          const phrase = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finals = `${finals} ${phrase}`.trim();
          } else {
            interim = `${interim} ${phrase}`.trim();
          }
        }
        sessionFinals = finals;
        const combined = [committedTranscriptRef.current, finals, interim]
          .filter(Boolean)
          .join(' ')
          .trim();
        liveTranscriptRef.current = combined;
        setLiveTranscript(combined);
      };

      rec.onerror = (event) => {
        const code = event?.error || '';
        // On cold first tap, SpeechRecognition can briefly fire 'aborted'/'audio-capture' while the mic hardware spins up.
        if (
          (code === 'aborted' || code === 'audio-capture') &&
          coldSpeechRetries < 1 &&
          isListeningActiveRef.current &&
          !liveTranscriptRef.current.trim()
        ) {
          coldSpeechRetries += 1;
          void beginMediaCapture();
          setTimeout(() => {
            if (isListeningActiveRef.current && !fatalSpeechError) {
              mountRecognition();
            }
          }, 220);
          return;
        }
        if (
          code === 'not-allowed' ||
          code === 'service-not-allowed' ||
          code === 'network' ||
          code === 'audio-capture' ||
          code === 'aborted' ||
          code === 'language-not-supported'
        ) {
          fatalSpeechError = true;
          setSpeechNotice(
            'Live browser captions unavailable here. Speak naturally or type below.'
          );
          if (mediaStreamRef.current) {
            ensureTranscribeFallback(mediaStreamRef.current);
          } else {
            void beginMediaCapture();
          }
        }
      };

      rec.onend = () => {
        if (sessionFinals) {
          committedTranscriptRef.current = [committedTranscriptRef.current, sessionFinals]
            .filter(Boolean)
            .join(' ')
            .trim();
        }
        if (isListeningActiveRef.current && !fatalSpeechError) {
          setTimeout(() => {
            if (isListeningActiveRef.current && !fatalSpeechError) {
              mountRecognition();
            }
          }, 140);
        }
      };

      try {
        rec.start();
        recognitionRef.current = rec;
      } catch {
        fatalSpeechError = true;
        setSpeechNotice(
          'Live browser captions unavailable here. Speak naturally or type below.'
        );
        if (mediaStreamRef.current) {
          ensureTranscribeFallback(mediaStreamRef.current);
        } else {
          void beginMediaCapture();
        }
      }
    };

    // Start SpeechRecognition AND media capture immediately inside user click gesture so tap #1 never misses initial audio
    if (SpeechRec) {
      mountRecognition();
      void beginMediaCapture();
    } else {
      setSpeechNotice(
        'Live browser captions unavailable here. Speak naturally or type below.'
      );
      void beginMediaCapture();
    }
  }, [cleanupAudioHardware, language]);

  const handleStopAgentSession = useCallback(async () => {
    agentSessionGenRef.current += 1;
    agentFallbackWebSocketRef.current = null;
    isAgentConnectedRef.current = false;
    clearAgentDuckingTimer();
    setDuckingState(false);
    setUserAgentMicMuted(false);
    onSetAgentMicMuted(false);
    setIsAgentStarting(false);
    setAgentAudioLevel(0);
    try {
      await conversation.endSession();
    } catch {
      // ignore close errors
    }
  }, [clearAgentDuckingTimer, conversation, onSetAgentMicMuted, setDuckingState]);

  const handleStartAgentSession = useCallback(async () => {
    if (isAgentActive) {
      handleStopAgentSession();
      return;
    }
    if (isOrbStartingRef.current) {
      return;
    }
    unlockAudioContext();
    isOrbStartingRef.current = true;

    // Ensure Tap to Speak hardware/context is completely torn down first
    if (orbStateRef.current === 'listening' || isListeningActiveRef.current) {
      await stopListening('cancel');
    } else {
      cleanupAudioHardware();
    }

    const gen = ++agentSessionGenRef.current;
    agentHasConnectedThisAttemptRef.current = false;
    agentFallbackWebSocketRef.current = null;
    agentSessionUuidRef.current = makeIdempotencyKey();
    recentAgentUtterancesRef.current = [];
    processedAgentEventsRef.current = new Set();
    clearAgentDuckingTimer();
    setDuckingState(false);
    setUserAgentMicMuted(false);
    onSetAgentMicMuted(false);

    setErrorMessage(null);
    setAgentError(null);
    setIsAgentStarting(true);
    setAgentPanelOpen(true);

    try {
      // Play the exact AI bubble pop sound ONCE before microphone capture opens
      await playBubblePopSoundOnce();

      if (agentSessionGenRef.current !== gen) {
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone access is not supported in this browser.');
      }

      const probeStream = await requestMicrophoneStreamWithEchoCancellation();
      for (const track of probeStream.getTracks()) {
        track.stop();
      }

      if (agentSessionGenRef.current !== gen) {
        return;
      }

      const session = await api.createElevenLabsSession();
      if (agentSessionGenRef.current !== gen) {
        return;
      }
      agentUsedCachedCredRef.current = Boolean(session.cacheHit);
      agentRetriedFreshCredRef.current = false;

      setAgentMessages([]);

      if (session.conversationToken) {
        agentFallbackWebSocketRef.current = {
          signedUrl: session.signedUrl,
          voiceId: session.voiceId,
          gen,
        };
        conversation.startSession({
          conversationToken: session.conversationToken,
          connectionType: 'webrtc',
          overrides: {
            tts: {
              voiceId: session.voiceId,
            },
          },
        });
      } else {
        conversation.startSession({
          signedUrl: session.signedUrl,
          connectionType: 'websocket',
          overrides: {
            tts: {
              voiceId: session.voiceId,
            },
          },
        });
      }
    } catch (err: unknown) {
      if (agentSessionGenRef.current !== gen) {
        return;
      }
      setIsAgentStarting(false);
      setAgentAudioLevel(0);
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to connect to Sunio Agent.';
      setAgentError(message);
    } finally {
      isOrbStartingRef.current = false;
    }
  }, [
    cleanupAudioHardware,
    clearAgentDuckingTimer,
    conversation,
    handleStopAgentSession,
    isAgentActive,
    onSetAgentMicMuted,
    setDuckingState,
    stopListening,
  ]);

  const handleVoicePillStart = useCallback(() => {
    setAgentPanelOpen(false);
    setAgentError(null);

    if (orbStateRef.current === 'listening' || orbStateRef.current === 'understanding') {
      return;
    }

    unlockAudioContext();
    const popGen = ++dictatePopGenRef.current;
    dictatePendingPopRef.current = true;
    dictateCancelledDuringPopRef.current = false;

    const beginAfterPop = async () => {
      try {
        if (isAgentActive) {
          await handleStopAgentSession();
        }
        // Play the exact AI bubble pop sound ONCE before microphone capture begins
        await playBubblePopSoundOnce();
      } finally {
        if (dictatePopGenRef.current === popGen) {
          dictatePendingPopRef.current = false;
        }
      }

      if (
        dictatePopGenRef.current !== popGen ||
        dictateCancelledDuringPopRef.current ||
        orbStateRef.current === 'listening' ||
        orbStateRef.current === 'understanding'
      ) {
        return;
      }
      void startListening();
    };

    void beginAfterPop();
  }, [handleStopAgentSession, isAgentActive, startListening]);

  const handleVoicePillStop = useCallback(
    ({ reason }: { reason: VoicePillStopReason; duration: number }) => {
      if (reason === 'disabled' || reason === 'unmount') {
        if (dictatePendingPopRef.current) {
          dictateCancelledDuringPopRef.current = true;
          dictatePopGenRef.current += 1;
          dictatePendingPopRef.current = false;
        }
        return;
      }

      if (dictatePendingPopRef.current) {
        dictateCancelledDuringPopRef.current = true;
        dictatePopGenRef.current += 1;
        dictatePendingPopRef.current = false;
        return;
      }

      if (orbStateRef.current !== 'listening' && !isListeningActiveRef.current) return;

      if (reason === 'cancel' || reason === 'escape' || reason === 'blur' || reason === 'mic-denied') {
        void stopListening('cancel');
      } else {
        void stopListening('submit');
      }
    },
    [stopListening]
  );

  const handleOrbClick = () => {
    if (isAgentConnected) {
      setUserAgentMicMuted((prev) => !prev);
      return;
    }
    if (isAgentConnecting || isOrbStartingRef.current) return;

    void handleStartAgentSession();
  };

  const canSendComposer =
    typedInput.trim().length > 0 &&
    orbState !== 'understanding' &&
    uploadProgress === null;

  const removeUploadCard = useCallback((cardId: string) => {
    setUploadCards((prev) => {
      const target = prev.find((c) => c.id === cardId);
      if (target?.status === 'uploading') {
        uploadAbortRef.current?.abort();
      }
      if (target?.previewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((c) => c.id !== cardId);
    });
  }, []);

  const replaceUploadCard = useCallback((cardId: string) => {
    const target = uploadCardsRef.current.find((c) => c.id === cardId);
    if (target?.status === 'uploading') {
      uploadAbortRef.current?.abort();
    }
    replacingCardIdRef.current = cardId;
    composerFileInputRef.current?.click();
  }, []);

  const processSelectedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const replaceId = replacingCardIdRef.current;
      replacingCardIdRef.current = null;

      if (uploadProgress !== null) {
        setErrorMessage('A document upload is currently in progress. Please wait or cancel it first.');
        return;
      }

      const maxFiles = uploadLimits.maxFiles || 5;
      const maxBytes = uploadLimits.maxFileSizeBytes || 10 * 1024 * 1024;
      const maxMbLabel = Math.max(1, Math.round(maxBytes / (1024 * 1024)));

      const toProcess = files.slice(0, maxFiles);
      const validFiles: File[] = [];
      const validCardIds: string[] = [];
      const newCards: UploadCardItem[] = [];
      let rejectedMessage: string | null =
        files.length > maxFiles ? `You can upload up to ${maxFiles} images or PDFs at a time.` : null;

      for (const file of toProcess) {
        const mimeType = inferAttachmentMimeType(file);
        const isSupported = SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType);
        const isPdf = mimeType === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        const typeLabel = getUploadTypeLabel(mimeType, file.name);
        const cardId = makeIdempotencyKey();

        if (!isSupported) {
          const msg = `Unsupported file "${file.name}". Please upload JPG, JPEG, PNG, WEBP, or PDF files.`;
          rejectedMessage = rejectedMessage || msg;
          newCards.push({
            id: cardId,
            name: file.name,
            fileTypeLabel: typeLabel,
            isPdf,
            sizeBytes: file.size,
            status: 'failed',
            progress: 0,
            error: msg,
          });
          continue;
        }
        if (file.size <= 0) {
          const msg = `"${file.name}" is empty (0 bytes).`;
          rejectedMessage = rejectedMessage || msg;
          newCards.push({
            id: cardId,
            name: file.name,
            fileTypeLabel: typeLabel,
            isPdf,
            sizeBytes: file.size,
            status: 'failed',
            progress: 0,
            error: msg,
          });
          continue;
        }
        if (file.size > maxBytes) {
          const msg = `"${file.name}" exceeds the ${maxMbLabel} MB limit.`;
          rejectedMessage = rejectedMessage || msg;
          newCards.push({
            id: cardId,
            name: file.name,
            fileTypeLabel: typeLabel,
            isPdf,
            sizeBytes: file.size,
            status: 'failed',
            progress: 0,
            error: msg,
          });
          continue;
        }

        const previewUrl =
          mimeType.startsWith('image/') && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : undefined;
        validFiles.push(file);
        validCardIds.push(cardId);
        newCards.push({
          id: cardId,
          name: file.name,
          fileTypeLabel: typeLabel,
          isPdf,
          sizeBytes: file.size,
          previewUrl,
          status: 'uploading',
          progress: 5,
        });
      }

      // If replacing a card, revoke its old preview URL and swap cleanly
      setUploadCards((prev) => {
        const filtered = replaceId
          ? prev.filter((c) => {
              if (c.id === replaceId && c.previewUrl?.startsWith('blob:')) {
                URL.revokeObjectURL(c.previewUrl);
              }
              return c.id !== replaceId;
            })
          : prev.filter((c) => c.status === 'uploading');
        return [...filtered, ...newCards];
      });

      if (validFiles.length === 0) {
        if (rejectedMessage) {
          setErrorMessage(rejectedMessage);
        }
        return;
      }

      const promptText = typedInput.trim();
      setTypedInput('');
      setLiveTranscript('');
      setCustomCalcSteps(null);
      setEditingCalcStepId(null);
      setIsEditingTranscript(false);
      if (isAgentActive) {
        void handleStopAgentSession();
      }
      setAgentPanelOpen(false);
      setAgentError(null);
      setErrorMessage(rejectedMessage);
      setUploadingFileNames(validFiles.map((f) => f.name));
      setUploadProgress(5);

      const abortController = new AbortController();
      uploadAbortRef.current = abortController;
      const validIdSet = new Set(validCardIds);

      try {
        const res = await api.uploadDocumentJob(
          {
            files: validFiles,
            text: promptText || undefined,
            source: 'text',
            conversationId,
            language,
            idempotencyKey: makeIdempotencyKey(),
          },
          {
            signal: abortController.signal,
            onUploadProgress: (pct) => {
              setUploadProgress(pct);
              setUploadCards((prev) =>
                prev.map((c) => (validIdSet.has(c.id) ? { ...c, progress: pct } : c))
              );
            },
          }
        );

        uploadAbortRef.current = null;
        setUploadProgress(null);
        setUploadingFileNames([]);
        setUploadCards((prev) =>
          prev.map((c) =>
            validIdSet.has(c.id)
              ? { ...c, status: 'uploaded', progress: 100, jobId: res.job.id, error: undefined }
              : c
          )
        );
        if (onJobCreated) {
          await onJobCreated(res.job, res.messages);
        }
      } catch (err: unknown) {
        uploadAbortRef.current = null;
        setUploadProgress(null);
        setUploadingFileNames([]);
        const errMsg =
          err instanceof Error ? err.message : 'Unable to upload file for analysis.';
        if (errMsg === 'Upload cancelled.') {
          setUploadCards((prev) =>
            prev.filter((c) => {
              if (validIdSet.has(c.id) && c.previewUrl?.startsWith('blob:')) {
                URL.revokeObjectURL(c.previewUrl);
              }
              return !validIdSet.has(c.id);
            })
          );
          return;
        }
        setUploadCards((prev) =>
          prev.map((c) =>
            validIdSet.has(c.id) ? { ...c, status: 'failed', error: errMsg } : c
          )
        );
        setErrorMessage(errMsg);
      }
    },
    [
      conversationId,
      handleStopAgentSession,
      isAgentActive,
      language,
      onJobCreated,
      typedInput,
      uploadLimits.maxFileSizeBytes,
      uploadLimits.maxFiles,
      uploadProgress,
    ]
  );

  useEffect(() => {
    if (!pendingDroppedBatch || pendingDroppedBatch.files.length === 0) return;
    if (lastConsumedDropIdRef.current === pendingDroppedBatch.id) return;
    lastConsumedDropIdRef.current = pendingDroppedBatch.id;
    onDroppedBatchConsumed?.(pendingDroppedBatch.id);
    void processSelectedFiles(pendingDroppedBatch.files);
  }, [onDroppedBatchConsumed, pendingDroppedBatch, processSelectedFiles]);

  const handleComposerAttach = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;
    if (!selected || selected.length === 0) return;
    // Copy FileList before clearing input.value so live FileList isn't cleared prior to reading
    const pickedFiles = Array.from(selected);
    event.target.value = '';
    await processSelectedFiles(pickedFiles);
  };

  const handleTextSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = typedInput.trim();
    if (!cleaned || orbState === 'understanding' || uploadProgress !== null) return;
    if (isAgentActive) {
      void handleStopAgentSession();
    }
    setAgentPanelOpen(false);
    setAgentError(null);
    void submitToAssistant({
      text: cleaned,
      source: 'text',
    });
  };

  const handleTranscriptEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isTranscribingEdit || isSubmittingDictate) return;
    const cleaned = liveTranscript.trim();
    if (!cleaned) return;
    void submitToAssistant({ text: cleaned, source: 'voice' });
  };

  const startEditingAction = (action: ExecutedActionRecord) => {
    setEditingActionId(action.id);
    const draft: Record<string, string> = {};
    for (const [k, v] of Object.entries(action.editableFields)) {
      if (k === 'is_all_day') continue;
      draft[k] = v !== undefined && v !== null ? String(v) : '';
    }
    setEditDraft(draft);
  };

  const getReviewDrafts = (messageId: number, items?: ReviewActionDraft[]) => {
    if (reviewDraftsByMsgId[messageId]) {
      return reviewDraftsByMsgId[messageId];
    }
    return (items || []).map((item) => ({
      ...item,
      selected: true,
    }));
  };

  const updateReviewDraft = (
    messageId: number,
    items: ReviewActionDraft[] | undefined,
    draftId: string,
    patch: Partial<ReviewActionDraft & { selected: boolean }>
  ) => {
    setReviewDraftsByMsgId((prev) => {
      const base = prev[messageId] ?? (items || []).map((it) => ({ ...it, selected: true }));
      return {
        ...prev,
        [messageId]: base.map((it) => (it.id === draftId ? { ...it, ...patch } : it)),
      };
    });
  };

  const removeReviewDraft = (
    messageId: number,
    items: ReviewActionDraft[] | undefined,
    draftId: string
  ) => {
    setReviewDraftsByMsgId((prev) => {
      const base = prev[messageId] ?? (items || []).map((it) => ({ ...it, selected: true }));
      return {
        ...prev,
        [messageId]: base.filter((it) => it.id !== draftId),
      };
    });
  };

  const handleSavePendingEdits = async (messageId: number, items?: ReviewActionDraft[]) => {
    const drafts = getReviewDrafts(messageId, items);
    const cleanedItems: ReviewActionDraft[] = drafts.map(({ selected: _sel, ...rest }) => rest);
    setSavingPendingEditsMsgId(messageId);
    setErrorMessage(null);
    try {
      const res = await api.updatePendingActions(messageId, {
        conversationId: conversationId ?? undefined,
        items: cleanedItems,
      });
      setReviewDraftsByMsgId((prev) => ({
        ...prev,
        [messageId]: res.reviewItems.map((it) => ({ ...it, selected: true })),
      }));
      setEditingReviewMsgId(null);
      setAgentMessages((prev) =>
        prev.map((m) =>
          m.assistantMessageId === messageId
            ? {
                ...m,
                reviewItems: res.reviewItems,
                needsClarification: res.needsClarification,
              }
            : m
        )
      );
      await onConversationUpdated(res.conversationId, undefined, undefined, {
        matchId: messageId,
        patch: {
          id: res.assistantMessageId,
          raw_text: res.replyText,
          review_items: res.reviewItems,
          needs_clarification: res.needsClarification,
        },
      });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save edits.');
    } finally {
      setSavingPendingEditsMsgId(null);
    }
  };

  const handleConfirmReviewItems = async (
    messageId: number,
    convId: number | undefined,
    items: ReviewActionDraft[] | undefined
  ) => {
    if (confirmingReviewRef.current.has(messageId)) return;
    const drafts = getReviewDrafts(messageId, items);
    const approved = drafts.filter((d) => d.selected).map(({ selected: _sel, ...rest }) => rest);
    if (approved.length === 0) {
      setErrorMessage('Select at least one item to confirm and save.');
      return;
    }

    confirmingReviewRef.current.add(messageId);
    setConfirmingReviewMsgId(messageId);
    setErrorMessage(null);
    if (!confirmIdemKeyByMsgRef.current[messageId]) {
      confirmIdemKeyByMsgRef.current[messageId] = makeIdempotencyKey();
    }

    try {
      const res = await api.confirmReviewedActions({
        messageId,
        conversationId: convId ?? conversationId ?? undefined,
        approvedItems: approved,
        language,
        idempotencyKey: confirmIdemKeyByMsgRef.current[messageId],
      });

      if (!res.ok || !Array.isArray(res.actions) || res.actions.length === 0) {
        throw new Error('Confirmation did not save any records to the database.');
      }

      const refreshed = await onDataMutated();
      verifyRefreshedActions(res.actions, refreshed);
      onWorkspaceUpdates?.(res.workspaceUpdates);

      setEditingReviewMsgId((curr) => (curr === messageId ? null : curr));
      setReviewDraftsByMsgId((prev) => {
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
      setAgentMessages((prev) =>
        prev.map((m) =>
          m.assistantMessageId === messageId
            ? {
                ...m,
                actions: res.actions,
                reviewItems: [],
                reviewStatus: res.reviewStatus ?? 'confirmed',
                confirmResults: res.results,
                needsClarification: false,
                clarificationQuestion: null,
              }
            : m
        )
      );

      await onConversationUpdated(res.conversationId, undefined, undefined, {
        matchId: messageId,
        patch: {
          id: res.assistantMessageId,
          raw_text: res.replyText,
          actions: res.actions,
          review_items: [],
          review_status: res.reviewStatus ?? 'confirmed',
          confirm_results: res.results,
          document_status: res.documentStatus,
          needs_clarification: false,
          clarification_question: null,
        },
      });
      notifyExecutedActions(res.actions, res.results);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to confirm selected items.');
    } finally {
      confirmingReviewRef.current.delete(messageId);
      setConfirmingReviewMsgId((curr) => (curr === messageId ? null : curr));
    }
  };

  const handleDiscardReviewItems = async (messageId: number) => {
    if (confirmingReviewRef.current.has(messageId)) return;
    setDiscardingReviewMsgId(messageId);
    setErrorMessage(null);
    try {
      const res = await api.discardPendingActions(messageId, conversationId ?? undefined);
      setEditingReviewMsgId((curr) => (curr === messageId ? null : curr));
      setReviewDraftsByMsgId((prev) => {
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
      setAgentMessages((prev) =>
        prev.map((m) =>
          m.assistantMessageId === messageId
            ? {
                ...m,
                reviewItems: [],
                reviewStatus: 'discarded',
                needsClarification: false,
                clarificationQuestion: null,
              }
            : m
        )
      );
      await onConversationUpdated(res.conversationId || conversationId || 0, undefined, undefined, {
        matchId: messageId,
        patch: {
          raw_text: res.replyText,
          review_items: [],
          review_status: 'discarded',
          document_status: 'discarded',
          needs_clarification: false,
          clarification_question: null,
        },
      });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to discard pending items.');
    } finally {
      setDiscardingReviewMsgId((curr) => (curr === messageId ? null : curr));
    }
  };

  const saveEditedAction = async (
    action: ExecutedActionRecord,
    assistantMessageId?: number
  ) => {
    setSavingEdit(true);
    try {
      const updates: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(editDraft)) {
        if (k === 'amount') {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) updates[k] = num;
        } else {
          updates[k] = v;
        }
      }

      await api.updateExecutedAction(
        action.targetSection,
        action.recordId,
        assistantMessageId,
        updates
      );

      setEditingActionId(null);
      if (conversationId) {
        await onConversationUpdated(conversationId);
      }
      await onDataMutated();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update action.');
    } finally {
      setSavingEdit(false);
    }
  };

  // Deterministic live provisional calculation while speaking or typing
  const liveCalcBase = useMemo(() => {
    const src = orbState === 'listening' ? liveTranscript : typedInput;
    return parseLiveUtteranceDeterministically(src);
  }, [liveTranscript, orbState, typedInput]);

  // Reset custom step overrides whenever transcript/input changes cleanly
  useEffect(() => {
    setCustomCalcSteps(null);
    setEditingCalcStepId(null);
  }, [liveTranscript, typedInput]);

  const activeMathSteps = customCalcSteps ?? liveCalcBase.mathSteps;
  const activeMathEvaluated = useMemo(
    () => evaluateCalcSteps(activeMathSteps),
    [activeMathSteps]
  );

  const liveCalc = useMemo(() => {
    if (customCalcSteps !== null) {
      return {
        ...liveCalcBase,
        hasCalculation: activeMathSteps.length > 0 || liveCalcBase.items.length > 0,
        mathSteps: activeMathSteps,
        mathEquation: activeMathEvaluated.equation,
        mathResultPaise: activeMathEvaluated.resultPaise,
        mathResult:
          activeMathEvaluated.resultPaise !== null
            ? activeMathEvaluated.resultPaise / 100
            : null,
        mathPreview: activeMathEvaluated.equation,
      };
    }
    return liveCalcBase;
  }, [activeMathEvaluated.equation, activeMathEvaluated.resultPaise, activeMathSteps, customCalcSteps, liveCalcBase]);

  const handleRemoveCalcStep = (stepId: string) => {
    const next = activeMathSteps.filter((s) => s.id !== stepId);
    setCustomCalcSteps(next);
    if (orbState !== 'listening' && next.length > 0) {
      const symMap: Record<CalcOperator, string> = { '+': '+', '-': '-', '*': '*', '/': '/' };
      const rebuilt = next
        .map((s, idx) =>
          idx === 0 ? formatPaiseAmount(s.amountPaise) : `${symMap[s.operator]} ${formatPaiseAmount(s.amountPaise)}`
        )
        .join(' ');
      setTypedInput(rebuilt);
    }
  };

  const handleSaveCalcStepEdit = (stepId: string) => {
    const parsedNum = Number(calcStepDraftVal);
    if (!Number.isFinite(parsedNum) || parsedNum < 0) {
      setEditingCalcStepId(null);
      return;
    }
    const nextPaise = Math.round(parsedNum * 100);
    const next = activeMathSteps.map((s) =>
      s.id === stepId ? { ...s, amountPaise: nextPaise, amount: nextPaise / 100 } : s
    );
    setCustomCalcSteps(next);
    setEditingCalcStepId(null);
  };

  const formatPendingDueDisplay = (dueAt?: string | null, isAllDay?: boolean) => {
    if (!dueAt) return 'Time needed';
    const ts = Date.parse(dueAt);
    if (Number.isNaN(ts)) return dueAt;
    const d = new Date(ts);
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
    const tomorrow = new Date(now.getTime() + 86400000);
    const tomorrowKey = `${tomorrow.getFullYear()}-${tomorrow.getMonth()}-${tomorrow.getDate()}`;
    const targetKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const dayPrefix =
      targetKey === todayKey
        ? 'Today'
        : targetKey === tomorrowKey
        ? 'Tomorrow'
        : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    if (isAllDay) return `${dayPrefix} (All day)`;
    const timePart = d.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${dayPrefix}, ${timePart}`;
  };

  const renderPendingReviewCard = (opts: {
    messageId: number;
    conversationId?: number;
    items?: ReviewActionDraft[];
    reviewStatus?: PendingReviewStatus | null;
    confirmResults?: PendingConfirmResultItem[];
  }) => {
    const { messageId, conversationId: convId, items, reviewStatus, confirmResults } = opts;
    const drafts = getReviewDrafts(messageId, items);
    const failedConfirmResults = (confirmResults || []).filter((r) => r.status === 'failed');

    if (reviewStatus === 'discarded') {
      return null;
    }

    if (reviewStatus === 'confirmed' || drafts.length === 0) {
      if (failedConfirmResults.length === 0) return null;
      return (
        <div className="mt-2.5 rounded-xl bg-amber-500/[0.06] border border-amber-500/25 px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11.5px] uppercase tracking-[0.08em] text-amber-300">
            <CircleAlertIcon className="w-3.5 h-3.5 shrink-0" />
            <span>Some items could not be saved</span>
          </div>
          <ul className="space-y-1 text-[13px] text-amber-200/90">
            {failedConfirmResults.map((item) => (
              <li key={item.draftId} className="flex items-start gap-2">
                <span className="text-amber-400">•</span>
                <span>
                  <span className="font-medium text-white">{item.label}</span>
                  {item.error ? ` — ${item.error}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    const isEditing = editingReviewMsgId === messageId;
    const isConfirming = confirmingReviewMsgId === messageId;
    const isSavingEdits = savingPendingEditsMsgId === messageId;
    const isDiscarding = discardingReviewMsgId === messageId;
    const isBusy = isConfirming || isSavingEdits || isDiscarding;

    const categoryOrder: ActionTargetSection[] = [
      'expenses',
      'grocery',
      'reminders',
      'money_lent',
      'thoughts',
    ];
    const grouped = categoryOrder
      .map((sec) => ({
        section: sec,
        label: SECTION_LABELS[sec],
        items: drafts.filter((d) => d.targetSection === sec),
      }))
      .filter((g) => g.items.length > 0);

    const flaggedCount = drafts.filter((d) => d.needsClarification).length;
    const selectedCount = drafts.filter((d) => d.selected).length;

    return (
      <div className="mt-3 rounded-xl bg-[#050507] border border-white/[0.1] p-3 sm:p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.07]">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-[#2F6BFF] shrink-0" />
            <span className="text-[13px] font-medium text-white">
              I understood the following:
            </span>
          </div>
          {flaggedCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-md">
              <CircleAlertIcon className="w-3 h-3 shrink-0" />
              {flaggedCount} {flaggedCount === 1 ? 'item needs' : 'items need'} details
            </span>
          )}
        </div>

        {!isEditing ? (
          <div className="space-y-3">
            {grouped.map((group) => (
              <div key={group.section} className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-[0.09em] text-[#87CEFA]/90 font-medium">
                  {group.label}
                </div>
                <div className="space-y-1.5">
                  {group.items.map((draft) => {
                    const sym = formatCurrencySymbol(draft.currency || currency);
                    const isDeleteOp =
                      draft.actionType.endsWith('_delete') || draft.actionType === 'grocery_remove';
                    const isCompleteOp =
                      draft.actionType.endsWith('_complete') || draft.actionType === 'money_lent_repaid';
                    const isUpdateOp = draft.actionType.endsWith('_update');

                    const formatNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
                    const pluralUnit = (u: string, q: number) => {
                      if (q === 1 || u === 'kg' || u === 'g' || u === 'ml' || u === 'dozen' || u.endsWith('s')) {
                        return u;
                      }
                      return u === 'box' ? 'boxes' : `${u}s`;
                    };

                    let detailText = '';
                    if (isDeleteOp) {
                      detailText = 'Remove';
                    } else if (draft.actionType === 'money_lent_repaid') {
                      detailText = 'Mark as repaid';
                    } else if (isCompleteOp) {
                      detailText = 'Mark completed';
                    } else if (draft.targetSection === 'expenses') {
                      const qtyPart =
                        typeof draft.unitQuantity === 'number' && draft.unitQuantity > 0
                          ? draft.unit
                            ? `${draft.unitQuantity} ${pluralUnit(draft.unit, draft.unitQuantity)}`
                            : `${draft.unitQuantity}`
                          : '';
                      if (
                        draft.priceMode === 'unit' &&
                        draft.unitQuantity &&
                        draft.unitPrice &&
                        typeof draft.amount === 'number' &&
                        draft.amount > 0
                      ) {
                        detailText = `${qtyPart} × ${sym}${formatNum(draft.unitPrice)} = ${sym}${formatNum(draft.amount)}`;
                      } else if (
                        draft.priceMode === 'ambiguous' &&
                        draft.candidateAmount &&
                        draft.unitQuantity
                      ) {
                        detailText = `${qtyPart} · ${sym}${formatNum(draft.candidateAmount)} (Total or each?)`;
                      } else if (typeof draft.amount === 'number' && draft.amount > 0) {
                        detailText = qtyPart
                          ? `${qtyPart} · ${sym}${formatNum(draft.amount)}`
                          : `${sym}${formatNum(draft.amount)}`;
                      } else {
                        detailText = qtyPart ? `${qtyPart} · Amount needed` : 'Amount needed';
                      }
                    } else if (draft.targetSection === 'money_lent') {
                      detailText =
                        typeof draft.amount === 'number' && draft.amount > 0
                          ? `${sym}${formatNum(draft.amount)}`
                          : 'Amount needed';
                    } else if (draft.targetSection === 'grocery') {
                      detailText = draft.quantity?.trim() ? draft.quantity.trim() : '';
                    } else if (draft.targetSection === 'reminders') {
                      detailText = formatPendingDueDisplay(draft.dueAt, draft.isAllDay);
                    }

                    const isAmbiguousExpense =
                      draft.targetSection === 'expenses' &&
                      draft.priceMode === 'ambiguous' &&
                      typeof draft.candidateAmount === 'number' &&
                      draft.candidateAmount > 0 &&
                      typeof draft.unitQuantity === 'number' &&
                      draft.unitQuantity > 1;
                    const candidateEachTotal = isAmbiguousExpense
                      ? Number(
                          (
                            Math.round(
                              (draft.unitQuantity || 1) * Math.round((draft.candidateAmount || 0) * 100)
                            ) / 100
                          ).toFixed(2)
                        )
                      : null;

                    return (
                      <div
                        key={draft.id}
                        className={`flex flex-col gap-1.5 rounded-lg px-2.5 py-1.5 border ${
                          draft.needsClarification
                            ? 'bg-amber-500/[0.05] border-amber-500/25'
                            : 'bg-white/[0.02] border-white/[0.06]'
                        }`}
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1 py-0.5">
                          <input
                            type="checkbox"
                            checked={draft.selected}
                            onChange={(e) =>
                              updateReviewDraft(messageId, items, draft.id, {
                                selected: e.target.checked,
                              })
                            }
                            className="mt-0.5 w-4 h-4 rounded border-[#252730] bg-[#000000] accent-[#2F6BFF] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[13.5px] text-white leading-snug">
                              <span className="font-medium">
                                {draft.label || 'Missing title'}
                              </span>
                              {isUpdateOp && (
                                <span className="ml-1.5 text-[11px] text-[#87CEFA]">(Update)</span>
                              )}
                              {detailText && (
                                <span
                                  className={
                                    draft.needsClarification
                                      ? 'text-amber-300'
                                      : 'text-[#d6d8df]'
                                  }
                                >
                                  {' '}
                                  — {detailText}
                                </span>
                              )}
                            </div>
                            {draft.targetSection === 'expenses' &&
                              (draft.category || draft.date) && (
                                <div className="text-[11px] text-[#686c76] mt-0.5">
                                  {[draft.category, draft.date].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            {draft.needsClarification && draft.reason && (
                              <div className="text-[11.5px] text-amber-300/95 mt-0.5">
                                {draft.reason}
                              </div>
                            )}
                          </div>
                        </label>
                        {isAmbiguousExpense && candidateEachTotal !== null && (
                          <div className="flex flex-wrap items-center gap-2 pl-6 pb-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateReviewDraft(messageId, items, draft.id, {
                                  priceMode: 'total',
                                  unitPrice: null,
                                  amount: draft.candidateAmount ?? null,
                                  needsClarification: false,
                                  missingFields: [],
                                  reason: undefined,
                                })
                              }
                              className="px-3 py-1.5 rounded-md text-[12px] font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.14] text-white transition-colors cursor-pointer"
                            >
                              {sym}
                              {formatNum(draft.candidateAmount!)} Total
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateReviewDraft(messageId, items, draft.id, {
                                  priceMode: 'unit',
                                  unitPrice: draft.candidateAmount ?? null,
                                  amount: candidateEachTotal,
                                  needsClarification: false,
                                  missingFields: [],
                                  reason: undefined,
                                })
                              }
                              className="px-3 py-1.5 rounded-md text-[12px] font-medium bg-[#2F6BFF]/20 hover:bg-[#2F6BFF]/35 border border-[#2F6BFF]/40 text-white transition-colors cursor-pointer"
                            >
                              {sym}
                              {formatNum(draft.candidateAmount!)} Each ({sym}
                              {formatNum(candidateEachTotal)})
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2.5">
            {drafts.map((draft) => {
              const needsAmt =
                draft.actionType === 'expense_add' ||
                draft.actionType === 'expense_update' ||
                draft.actionType === 'money_lent_add' ||
                draft.actionType === 'money_lent_update';
              const isExpenseDraft =
                draft.actionType === 'expense_add' || draft.actionType === 'expense_update';
              const needsDate =
                draft.actionType === 'expense_add' ||
                draft.actionType === 'expense_update' ||
                draft.actionType === 'reminder_add' ||
                draft.actionType === 'reminder_update' ||
                draft.actionType === 'money_lent_add' ||
                draft.actionType === 'money_lent_update';
              return (
                <div
                  key={draft.id}
                  className="rounded-lg bg-[#030304] border border-white/[0.08] p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] uppercase tracking-[0.08em] text-[#87CEFA]">
                      {SECTION_LABELS[draft.targetSection]}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeReviewDraft(messageId, items, draft.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] text-[#686c76] hover:text-red-300 cursor-pointer"
                      aria-label={`Remove ${draft.label || 'item'}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={draft.label}
                      onChange={(e) =>
                        updateReviewDraft(messageId, items, draft.id, {
                          label: e.target.value,
                          ...(draft.targetSection === 'money_lent'
                            ? { person: e.target.value }
                            : draft.targetSection === 'thoughts'
                            ? { content: e.target.value }
                            : {}),
                        })
                      }
                      placeholder="Item / title / person / note"
                      className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                    />
                    {needsAmt && (
                      <input
                        type="number"
                        step="0.01"
                        value={draft.amount ?? ''}
                        onChange={(e) => {
                          const rawVal = e.target.value;
                          const nextAmt = rawVal === '' ? null : Number(rawVal);
                          updateReviewDraft(messageId, items, draft.id, {
                            amount: nextAmt,
                            ...(isExpenseDraft
                              ? {
                                  priceMode: 'total',
                                  unitPrice: null,
                                  needsClarification: nextAmt === null || nextAmt <= 0,
                                }
                              : {}),
                          });
                        }}
                        placeholder={`Total (${formatCurrencyLabel(draft.currency || currency)})`}
                        className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                      />
                    )}
                    {isExpenseDraft && (
                      <>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={draft.unitQuantity ?? ''}
                          onChange={(e) => {
                            const rawVal = e.target.value;
                            const nextQty = rawVal === '' ? null : Number(rawVal);
                            const up = draft.unitPrice;
                            const recomputed =
                              nextQty !== null && nextQty > 0 && typeof up === 'number' && up > 0
                                ? Number((Math.round(nextQty * Math.round(up * 100)) / 100).toFixed(2))
                                : draft.amount;
                            updateReviewDraft(messageId, items, draft.id, {
                              unitQuantity: nextQty,
                              amount: recomputed ?? null,
                            });
                          }}
                          placeholder="Qty (e.g. 2)"
                          className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                        />
                        <input
                          type="text"
                          value={draft.unit ?? ''}
                          onChange={(e) =>
                            updateReviewDraft(messageId, items, draft.id, {
                              unit: e.target.value || null,
                            })
                          }
                          placeholder="Unit (packet / kg / litre)"
                          className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                        />
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={draft.unitPrice ?? ''}
                          onChange={(e) => {
                            const rawVal = e.target.value;
                            const nextUp = rawVal === '' ? null : Number(rawVal);
                            const qty = draft.unitQuantity && draft.unitQuantity > 0 ? draft.unitQuantity : 1;
                            if (nextUp !== null && nextUp > 0) {
                              const recomputed = Number(
                                (Math.round(qty * Math.round(nextUp * 100)) / 100).toFixed(2)
                              );
                              updateReviewDraft(messageId, items, draft.id, {
                                unitPrice: nextUp,
                                unitQuantity: draft.unitQuantity ?? qty,
                                priceMode: 'unit',
                                amount: recomputed,
                                needsClarification: false,
                              });
                            } else {
                              updateReviewDraft(messageId, items, draft.id, {
                                unitPrice: null,
                                priceMode: 'total',
                              });
                            }
                          }}
                          placeholder={`Unit price (${formatCurrencyLabel(draft.currency || currency)})`}
                          className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                        />
                      </>
                    )}
                    {draft.actionType === 'grocery_add' || draft.actionType === 'grocery_update' ? (
                      <input
                        type="text"
                        value={draft.quantity || ''}
                        onChange={(e) =>
                          updateReviewDraft(messageId, items, draft.id, {
                            quantity: e.target.value,
                          })
                        }
                        placeholder="Quantity (e.g. 1 kg)"
                        className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                      />
                    ) : null}
                    {needsDate && (
                      <input
                        type="text"
                        value={draft.dueAt || draft.date || ''}
                        onChange={(e) =>
                          updateReviewDraft(messageId, items, draft.id, {
                            ...(draft.targetSection === 'reminders'
                              ? { dueAt: e.target.value }
                              : { date: e.target.value }),
                          })
                        }
                        placeholder={
                          draft.targetSection === 'reminders' ? 'ISO or YYYY-MM-DD' : 'YYYY-MM-DD'
                        }
                        className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                      />
                    )}
                    {draft.targetSection === 'expenses' && (
                      <input
                        type="text"
                        value={draft.category || ''}
                        onChange={(e) =>
                          updateReviewDraft(messageId, items, draft.id, {
                            category: e.target.value,
                          })
                        }
                        placeholder="Category"
                        className="bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
          {isEditing ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setEditingReviewMsgId(null);
                  setReviewDraftsByMsgId((prev) => {
                    const next = { ...prev };
                    delete next[messageId];
                    return next;
                  });
                }}
                className="min-h-[40px] sm:min-h-0 flex-1 sm:flex-initial px-3 py-1.5 rounded-lg border border-white/[0.1] text-[12.5px] text-[#9ea3b0] hover:text-white hover:bg-white/[0.04] transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSavePendingEdits(messageId, items)}
                className="min-h-[40px] sm:min-h-0 flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#2F6BFF] text-white text-[12.5px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {isSavingEdits ? 'Updating Preview…' : 'Update Preview'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleDiscardReviewItems(messageId)}
                className="min-h-[40px] sm:min-h-0 flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] text-[12.5px] text-[#9ea3b0] hover:text-red-300 hover:border-red-500/35 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
                {isDiscarding ? 'Discarding…' : 'Discard'}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setEditingReviewMsgId(messageId)}
                className="min-h-[40px] sm:min-h-0 flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.12] bg-white/[0.03] text-[12.5px] text-white hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy || selectedCount === 0}
                onClick={() => void handleConfirmReviewItems(messageId, convId, items)}
                className="min-h-[40px] sm:min-h-0 sm:h-8 w-full sm:w-auto justify-center gap-1.5 rounded-lg border-white/20 bg-white/[0.06] text-white hover:bg-white/[0.14] hover:border-white/30 px-3.5 text-[12.5px] font-medium"
              >
                <Check className="w-3.5 h-3.5" />
                {isConfirming ? 'Saving…' : 'Confirm & Save'}
              </Button>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderActionRow = (action: ExecutedActionRecord, assistantMsgId?: number) => {
    const isEditing = editingActionId === action.id;
    const isDeleted = action.actionType.endsWith('_delete') || action.actionType === 'grocery_remove';
    return (
      <div
        key={action.id}
        className="border-t border-white/[0.07] first:border-t-0 py-2.5 flex flex-col gap-2"
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onNavigateSection(action.targetSection, isDeleted ? undefined : action.recordId)}
            className="flex-1 text-left group flex items-center gap-2.5 cursor-pointer min-w-0"
          >
            <span className="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
              <Check className="w-2.5 h-2.5 stroke-[2.5]" />
            </span>
            <span className="text-[11.5px] uppercase tracking-[0.08em] text-[#2F6BFF] shrink-0">
              {SECTION_LABELS[action.targetSection]}
            </span>
            <span className="text-[#4b4e57]">·</span>
            <span className="text-[13.5px] text-white group-hover:text-[#2F6BFF] transition-colors truncate">
              {action.summary}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[#4b4e57] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all shrink-0" />
          </button>

          {!isDeleted && Object.keys(action.editableFields).length > 0 && (
            <button
              type="button"
              onClick={() => (isEditing ? setEditingActionId(null) : startEditingAction(action))}
              aria-label={`Edit ${action.summary}`}
              className="w-9 h-9 sm:w-7 sm:h-7 rounded-md flex items-center justify-center text-[#52555e] hover:text-white hover:bg-white/[0.06] cursor-pointer shrink-0"
            >
              {isEditing ? <X className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>

        {isEditing && (
          <div className="bg-[#050505] border border-[#121215] rounded-lg p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {Object.entries(editDraft).map(([fieldKey, fieldVal]) => (
              <label key={fieldKey} className="flex flex-col gap-1">
                <span className="text-[11px] uppercase tracking-[0.08em] text-[#686c76]">
                  {fieldKey.replace('_', ' ')}
                </span>
                <input
                  type={fieldKey === 'amount' ? 'number' : 'text'}
                  step={fieldKey === 'amount' ? '0.01' : undefined}
                  value={fieldVal}
                  onChange={(e) =>
                    setEditDraft((prev) => ({ ...prev, [fieldKey]: e.target.value }))
                  }
                  className="bg-[#030304] border border-[#121215] rounded-md px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
                />
              </label>
            ))}
            <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingActionId(null)}
                className="px-3 py-1.5 text-[12.5px] text-[#52555e] hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void saveEditedAction(action, assistantMsgId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#2F6BFF] text-white text-[12.5px] font-medium hover:bg-[#2F6BFF]/90 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                Save Changes
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const hasConversationHistory =
    messages.length > 0 ||
    pendingUserTurn !== null ||
    uploadProgress !== null ||
    activeConversationJob !== null;
  const hasAgentView =
    isAgentActive || (agentPanelOpen && (agentMessages.length > 0 || Boolean(agentError)));
  const isOrbDocked =
    orbState !== 'idle' || hasConversationHistory || isEditingTranscript || hasAgentView;
  const orbCompactSize: 'xs' | 'sm' | 'default' =
    stageHeight < 370 ? 'xs' : stageHeight < 460 ? 'sm' : 'default';
  const idleOrbOffsetY = stageHeight < 370 ? 10 : stageHeight < 460 ? 16 : 24;
  const activeDockedClearance = stageHeight < 420 ? 48 : DOCKED_BOTTOM_CLEARANCE;
  const dockedOffsetY = Math.max(54, Math.round(stageHeight / 2 - activeDockedClearance));

  const effectiveOrbState: OrbState = isAgentConnecting
    ? 'understanding'
    : isAgentConnected
    ? 'listening'
    : orbState;
  const effectiveAudioLevel = isAgentConnected ? agentAudioLevel : audioLevel;

  return (
    <div
      className="relative flex flex-col h-full w-full max-w-[980px] mx-auto px-3 sm:px-8 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:py-6 overflow-hidden bg-transparent"
    >
      {/* Top atmospheric blue-violet subtle light */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 w-[min(560px,100%)] h-[220px] bg-[radial-gradient(ellipse_at_top,rgba(47,107,255,0.14),rgba(90,76,245,0.05)_45%,transparent_75%)]"
      />

      {/* Minimal Conversation Header */}
      <div className="relative z-20 shrink-0 mb-1 sm:mb-2">
        <p className="text-[15.5px] sm:text-[18px] text-[#d6d8df] leading-snug">
          <GreetingText name={profile?.name} language={language} />
        </p>
      </div>

      {/* 2. MAIN STAGE — CHATGPT-STYLE GLASS IRIS ORB + INDEPENDENT SCROLLABLE LAYER BEHIND IT */}
      <div ref={stageRef} className="relative flex-1 min-h-0 w-full overflow-hidden">
        {/* LAYER A (z-0): Radial Glass Mask + Independent Scrollable Conversation/Transcript Layer */}
        <div className="absolute inset-0 z-0">
          <div
            className="absolute inset-0"
            style={
              isOrbDocked
                ? {
                    maskImage: `radial-gradient(circle 82px at 50% calc(100% - ${activeDockedClearance}px), rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.22) 48%, rgba(0,0,0,0.72) 78%, rgba(0,0,0,1) 100%)`,
                    WebkitMaskImage: `radial-gradient(circle 82px at 50% calc(100% - ${activeDockedClearance}px), rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.22) 48%, rgba(0,0,0,0.72) 78%, rgba(0,0,0,1) 100%)`,
                  }
                : undefined
            }
          >
            <div className="h-full w-full scroll-fade scrollbar-none overflow-y-auto px-0.5 sm:px-2">
              <div
                className={`min-h-full max-w-[740px] mx-auto flex flex-col justify-between py-2 sm:py-3 ${
                  isOrbDocked ? 'pb-[108px] sm:pb-[124px]' : ''
                }`}
              >
                {/* Idle Sunio Headline when no conversation active */}
                {!isOrbDocked && (
                  <div className="text-center pt-0.5 sm:pt-3">
                    <SplitHeading
                      revealKey="home-headline"
                      className="text-[28px] sm:text-[46px] lg:text-[52px] leading-[1.02] text-white tracking-[-0.03em]"
                    >
                      I'M ALL EARS.
                    </SplitHeading>
                    <p className="mt-1.5 sm:mt-2.5 text-[13px] sm:text-[14.5px] text-[#5c606b]">
                      Say it. Sunio Reminds You When It Matters
                    </p>
                  </div>
                )}

                {/* Live Continuous Speech Transcript & Deterministic Running Calculation Behind Docked Orb */}
                {orbState === 'listening' && (
                  <div className="w-full max-w-[660px] mx-auto pt-2 space-y-3">
                    <div className="flex items-center justify-center gap-2 text-[12px] uppercase tracking-[0.12em] text-[#87CEFA]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#2F6BFF] animate-pulse" />
                      <span>
                        {vadPhase === 'paused'
                          ? `Pause detected · keep speaking (${language})`
                          : `Listening · ${language}`}
                      </span>
                    </div>

                    {isEditingTranscript ? (
                      <form
                        onSubmit={handleTranscriptEditSubmit}
                        className="bg-[#030304]/95 backdrop-blur-md border border-[#121215] rounded-2xl p-4 space-y-3"
                      >
                        {isTranscribingEdit ? (
                          <div className="flex justify-center py-4">
                            <div className="inline-flex items-center gap-2 text-[13px] text-[#686c76]">
                              <LoaderCircleIcon className="w-4 h-4 animate-spin text-[#87CEFA]" />
                              <span className="shimmer">Transcribing audio...</span>
                            </div>
                          </div>
                        ) : (
                          <textarea
                            value={liveTranscript}
                            onChange={(e) => {
                              liveTranscriptRef.current = e.target.value;
                              committedTranscriptRef.current = e.target.value;
                              setLiveTranscript(e.target.value);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                if (!isTranscribingEdit && !isSubmittingDictate && liveTranscript.trim()) {
                                  void submitToAssistant({
                                    text: liveTranscript.trim(),
                                    source: 'voice',
                                  });
                                }
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                void stopListening('cancel');
                              }
                            }}
                            rows={3}
                            autoFocus
                            disabled={isSubmittingDictate}
                            placeholder="Edit recognized text..."
                            className="w-full bg-[#000000] border border-[#121215] rounded-xl px-4 py-3 text-[16px] text-white focus:outline-none focus:border-[#2F6BFF] resize-none scroll-fade scrollbar-none disabled:opacity-60"
                          />
                        )}
                        <div className="flex flex-wrap items-center justify-center gap-3">
                          <button
                            type="button"
                            disabled={isSubmittingDictate}
                            onClick={() => void stopListening('cancel')}
                            className="min-h-[42px] px-4 py-2 text-[13.5px] text-[#686c76] hover:text-white cursor-pointer disabled:opacity-40"
                          >
                            Discard
                          </button>
                          <MagneticButton
                            type="submit"
                            disabled={isTranscribingEdit || isSubmittingDictate || !liveTranscript.trim()}
                            showArrow
                            className="min-h-[42px]"
                          >
                            {isSubmittingDictate ? 'Saving…' : 'Confirm & Run'}
                          </MagneticButton>
                        </div>
                      </form>
                    ) : (
                      <div className="bg-[#030304]/90 backdrop-blur-md border border-[#121215] rounded-2xl px-4 sm:px-5 py-4 text-center space-y-3">
                        <div className="text-[18px] sm:text-[23px] leading-[1.45] text-white font-normal break-words">
                          {liveTranscript ? (
                            <TextReveal
                              as="div"
                              per="word"
                              preset="fade-in-blur"
                              speedReveal={1.85}
                              speedSegment={1.45}
                              className="text-white"
                            >
                              {liveTranscript}
                            </TextReveal>
                          ) : (
                            <span className="text-[#686c76]">
                              Listening continuously... pause naturally or correct yourself anytime.
                            </span>
                          )}
                        </div>

                        {speechNotice && (
                          <div className="space-y-2 pt-1">
                            <p className="text-[12px] text-[#87CEFA]">{speechNotice}</p>
                            <input
                              type="text"
                              value={liveTranscript}
                              onChange={(e) => {
                                liveTranscriptRef.current = e.target.value;
                                setLiveTranscript(e.target.value);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && liveTranscript.trim()) {
                                  e.preventDefault();
                                  void stopListening('submit');
                                }
                              }}
                              placeholder={`Type live words or math (e.g. 100 + 50 - 20)...`}
                              className="w-full rounded-xl bg-[#000000] border border-[#121215] px-3.5 py-2 text-[14px] text-white placeholder:text-[#52555e] focus:outline-none focus:border-[#2F6BFF]"
                            />
                          </div>
                        )}

                        <LiveCalculator
                          calculation={liveCalc}
                          currency={currency}
                          variant="listening"
                          editingStepId={editingCalcStepId}
                          stepDraftValue={calcStepDraftVal}
                          onStepDraftChange={setCalcStepDraftVal}
                          onStartEditStep={(stepId, initialValue) => {
                            setEditingCalcStepId(stepId);
                            setCalcStepDraftVal(initialValue);
                          }}
                          onSaveEditStep={handleSaveCalcStepEdit}
                          onRemoveStep={handleRemoveCalcStep}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* ElevenLabs Real-Time Two-Way Agent Transcript Behind Docked Orb */}
                {hasAgentView && orbState !== 'listening' && (
                  <div className="w-full space-y-4 pt-2">
                    <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/[0.12] px-4 py-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isAgentConnecting
                              ? 'bg-[#87CEFA] animate-pulse'
                              : isAgentConnected
                              ? conversation.isSpeaking
                                ? 'bg-[#2F6BFF] animate-pulse'
                                : 'bg-emerald-400 animate-pulse'
                              : 'bg-[#52555e]'
                          }`}
                        />
                        <span className="text-[12px] uppercase tracking-[0.1em] text-[#d6d8df] truncate">
                          {isAgentConnecting
                            ? 'Connecting to Sunio Agent…'
                            : isAgentConnected
                            ? conversation.isSpeaking
                              ? 'Sunio Agent · Speaking'
                              : userAgentMicMuted || agentMicMuted
                              ? 'Mic Muted · Sunio Agent'
                              : 'Listening · Sunio Agent'
                            : 'Sunio Agent Session Ended'}
                        </span>
                      </div>

                      {!isAgentActive && (
                        <button
                          type="button"
                          onClick={() => {
                            setAgentPanelOpen(false);
                            setAgentError(null);
                          }}
                          className="text-[12px] text-[#87CEFA] hover:underline shrink-0 cursor-pointer"
                        >
                          Return to Chat
                        </button>
                      )}
                    </div>

                    {agentMessages.length === 0 && isAgentActive && (
                      <div className="rounded-2xl bg-[#030304]/85 backdrop-blur-md border border-[#121215] px-5 py-4 text-center text-[14px] text-[#686c76]">
                        {isAgentConnecting
                          ? 'Establishing secure real-time voice session…'
                          : 'Connected. Speak naturally — your conversation and saved Sunio actions appear here.'}
                      </div>
                    )}

                    {agentMessages.map((item) => {
                      const displayText =
                        item.role === 'agent'
                          ? stripAgentStageDirections(item.text)
                          : item.text;
                      return (
                      <div
                        key={item.id}
                        className={`flex flex-col ${
                          item.role === 'user' ? 'items-end' : 'items-start'
                        }`}
                      >
                        <div
                          className={`max-w-[94%] sm:max-w-[90%] break-words rounded-2xl px-3.5 sm:px-4 py-3 text-[14.5px] leading-relaxed backdrop-blur-md border ${
                            item.role === 'user'
                              ? 'bg-[#030304] text-white border-[#121215]'
                              : 'bg-[#030304]/90 text-white border-white/[0.12]'
                          }`}
                        >
                          <div className="flex items-center gap-2 mb-1 text-[11px] uppercase tracking-[0.08em] text-[#686c76]">
                            <span>{item.role === 'user' ? 'You' : 'Sunio Agent'}</span>
                            {item.role === 'user' && (
                              <>
                                <span>·</span>
                                <span>voice</span>
                              </>
                            )}
                          </div>
                          <p className="leading-[1.6] whitespace-pre-wrap">{displayText}</p>

                          {item.role === 'user' && item.processing && (
                            <div className="mt-2 pt-2 border-t border-white/[0.07] inline-flex items-center gap-1.5 text-[12px] text-[#87CEFA]">
                              <LoaderCircleIcon className="w-3.5 h-3.5 animate-spin" />
                              <span>Processing action…</span>
                            </div>
                          )}

                          {item.role === 'user' &&
                            !item.processing &&
                            item.needsClarification &&
                            item.clarificationQuestion && (
                              <div className="mt-2 pt-2 border-t border-white/[0.07] inline-flex items-center gap-1.5 text-[12px] text-[#87CEFA]">
                                <CircleAlertIcon className="w-3.5 h-3.5 shrink-0" />
                                <span>{item.clarificationQuestion}</span>
                              </div>
                            )}

                          {item.role === 'user' &&
                            !item.processing &&
                            item.assistantMessageId &&
                            item.reviewStatus !== 'discarded' &&
                            ((item.reviewItems && item.reviewItems.length > 0) ||
                              (item.confirmResults && item.confirmResults.some((r) => r.status === 'failed'))) &&
                            renderPendingReviewCard({
                              messageId: item.assistantMessageId,
                              conversationId: item.conversationId ?? agentLinkedConvIdRef.current ?? undefined,
                              items: item.reviewItems,
                              reviewStatus: item.reviewStatus,
                              confirmResults: item.confirmResults,
                            })}

                          {item.role === 'user' &&
                            item.actions &&
                            item.actions.length > 0 && (
                              <div className="mt-2.5 pt-2 border-t border-[#121215]">
                                {item.actions.map((act) =>
                                  renderActionRow(act, item.assistantMessageId)
                                )}
                              </div>
                            )}
                        </div>
                      </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}

                {/* Multi-Turn Conversation Thread Behind Stationary Docked Orb */}
                {hasConversationHistory && !hasAgentView && orbState !== 'listening' && (
                  <div className="w-full space-y-4 pt-2">
                    {messages.map((msg, msgIdx) => {
                      const hasReminderAction =
                        msg.role === 'assistant' &&
                        msg.actions?.some(
                          (a) => a.actionType === 'reminder_add' || a.actionType === 'reminder_update'
                        );
                      const effectiveFeedback =
                        feedbackOverrides[msg.id] !== undefined
                          ? feedbackOverrides[msg.id]
                          : (msg.feedback ?? null);

                      if (msg.role === 'user') {
                        return (
                          <Message key={msg.id} from="user">
                            <div className="max-w-[94%] sm:max-w-[90%] break-words rounded-2xl px-3.5 sm:px-4 py-3 text-[14.5px] leading-relaxed backdrop-blur-md bg-[#030304] text-white border border-[#121215]">
                              <div className="flex items-center gap-2 mb-1 text-[11px] uppercase tracking-[0.08em] text-[#686c76]">
                                <span>You</span>
                                <span>·</span>
                                <span>{msg.source}</span>
                              </div>
                              <MessageContent>
                                {msg.source === 'voice' ? (
                                  <TextReveal
                                    as="p"
                                    per="word"
                                    preset="fade-in-blur"
                                    speedReveal={getWordRevealSpeed(msg.raw_text)}
                                    speedSegment={1.1}
                                    immediate={
                                      skipReplayVoiceMsgIdsRef.current.has(msg.id) ||
                                      revealedMsgIdsRef.current.has(msg.id)
                                    }
                                    className="leading-[1.6] whitespace-pre-wrap"
                                  >
                                    {msg.raw_text}
                                  </TextReveal>
                                ) : (
                                  <p className="leading-[1.6] whitespace-pre-wrap">{msg.raw_text}</p>
                                )}
                              </MessageContent>
                            </div>
                            <MessageFooter>
                              <MessageActionButton
                                label="Copy"
                                onClick={() => handleCopyMessage(msg.id, msg.raw_text)}
                              >
                                {copiedMsgId === msg.id ? (
                                  <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <CopyIcon className="w-3.5 h-3.5" />
                                )}
                              </MessageActionButton>
                              <MessageActionButton
                                label="Edit"
                                disabled={orbState === 'understanding'}
                                onClick={() => {
                                  setEditingUserMsg(msg);
                                  setEditUserMsgDraft(msg.raw_text);
                                }}
                              >
                                <PencilIcon className="w-3.5 h-3.5" />
                              </MessageActionButton>
                            </MessageFooter>
                          </Message>
                        );
                      }

                      const traceSteps = msg.trace_steps || [];
                      const stepLines = [
                        ...traceSteps.map((s) => s.content),
                        ...(msg.reasoning && msg.reasoning.trim() ? [msg.reasoning.trim()] : []),
                      ];
                      return (
                        <Message key={msg.id} from="assistant" className="w-full">
                          {stepLines.length > 0 && (
                            <div className="w-full px-1">
                              <ThoughtLine
                                working={false}
                                elapsed={msg.thinking_ms ? msg.thinking_ms / 1000 : undefined}
                                steps={stepLines}
                                label="Thinking…"
                                doneLabel="Thought for"
                                glyph="sparkle"
                                fontSize={15}
                                breathPeriod={1.6}
                                breathDepth={0.45}
                                settleDuration={350}
                                settleBlur={2}
                                collapsible
                                collapseOnSettle
                                showTimer
                              />
                            </div>
                          )}

                          <MessageContent className="w-full rounded-2xl px-4 py-3 text-[14.5px] leading-relaxed backdrop-blur-md bg-[#030304]/90 text-white border border-[#121215]">
                            <div className="flex flex-wrap items-center gap-2 mb-1.5 empty:hidden">
                              {msg.needs_clarification && (
                                <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.08em] text-[#87CEFA]">
                                  <CircleAlertIcon className="w-3.5 h-3.5" />
                                  <span>Needs clarification</span>
                                </div>
                              )}
                              {msg.document_status && (
                                <span
                                  className={`inline-flex items-center gap-1.5 text-[10.5px] uppercase tracking-[0.08em] px-2 py-0.5 rounded-md border ${
                                    msg.document_status === 'completed'
                                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                                      : msg.document_status === 'needs_review'
                                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                                      : msg.document_status === 'discarded'
                                      ? 'border-white/15 bg-white/[0.04] text-[#8a8f9b]'
                                      : 'border-red-500/35 bg-red-500/10 text-red-300'
                                  }`}
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                      msg.document_status === 'completed'
                                        ? 'bg-emerald-400'
                                        : msg.document_status === 'needs_review'
                                        ? 'bg-amber-400'
                                        : msg.document_status === 'discarded'
                                        ? 'bg-[#8a8f9b]'
                                        : 'bg-red-400'
                                    }`}
                                  />
                                  {msg.document_status === 'completed'
                                    ? 'Completed'
                                    : msg.document_status === 'needs_review'
                                    ? 'Needs review'
                                    : msg.document_status === 'discarded'
                                    ? 'Discarded'
                                    : 'Failed'}
                                </span>
                              )}
                            </div>
                            <TextReveal
                              as="p"
                              per="word"
                              preset="fade-in-blur"
                              speedReveal={getWordRevealSpeed(msg.raw_text)}
                              speedSegment={1.15}
                              immediate={revealedMsgIdsRef.current.has(msg.id)}
                              className="leading-[1.6] whitespace-pre-wrap"
                            >
                              {msg.raw_text}
                            </TextReveal>

                            {msg.actions && msg.actions.length > 0 && (
                              <div className="mt-3 pt-2 border-t border-[#121215]">
                                {msg.actions.map((act) => renderActionRow(act, msg.id))}
                              </div>
                            )}

                            {renderPendingReviewCard({
                              messageId: msg.id,
                              conversationId: msg.conversation_id,
                              items: msg.review_items,
                              reviewStatus: msg.review_status,
                              confirmResults: msg.confirm_results,
                            })}

                            {hasReminderAction && notificationPermission !== 'granted' && (
                              <div className="mt-2.5 pt-2 border-t border-white/[0.07] flex items-center justify-between gap-3 text-[12px] text-[#52555e]">
                                <span className="inline-flex items-center gap-1.5">
                                  <BellOff className="w-3.5 h-3.5 text-[#87CEFA] shrink-0" />
                                  {notificationPermission === 'denied'
                                    ? 'Reminder saved, but browser notifications are blocked in browser settings.'
                                    : notificationPermission === 'unsupported'
                                    ? 'Reminder saved, though this browser does not support desktop push notifications.'
                                    : 'Enable browser notifications to receive this alert when due.'}
                                </span>
                                {notificationPermission === 'default' && (
                                  <button
                                    type="button"
                                    onClick={() => void onRequestNotificationPermission()}
                                    className="text-[#2F6BFF] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Allow Alerts
                                  </button>
                                )}
                              </div>
                            )}
                          </MessageContent>

                          <MessageFooter>
                            <MessageActionButton
                              label="Copy"
                              onClick={() => handleCopyMessage(msg.id, msg.raw_text)}
                            >
                              {copiedMsgId === msg.id ? (
                                <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <CopyIcon className="w-3.5 h-3.5" />
                              )}
                            </MessageActionButton>
                            <MessageActionButton
                              label="Good response"
                              active={effectiveFeedback === 'like'}
                              onClick={() => void handleToggleFeedback(msg, 'like')}
                            >
                              <ThumbsUpIcon className="w-3.5 h-3.5" />
                            </MessageActionButton>
                            <MessageActionButton
                              label="Bad response"
                              active={effectiveFeedback === 'dislike'}
                              onClick={() => void handleToggleFeedback(msg, 'dislike')}
                            >
                              <ThumbsDownIcon className="w-3.5 h-3.5" />
                            </MessageActionButton>
                            <MessageActionButton
                              label="Retry"
                              disabled={orbState === 'understanding' || retryingMsgId === msg.id}
                              onClick={() => void handleRetryAssistantMessage(msgIdx, msg.id)}
                            >
                              <RefreshCcwIcon
                                className={`w-3.5 h-3.5 ${
                                  retryingMsgId === msg.id ? 'animate-spin' : ''
                                }`}
                              />
                            </MessageActionButton>
                          </MessageFooter>
                        </Message>
                      );
                    })}

                    {/* Immediate Optimistic Uploading User Message (before server returns 202) */}
                    {uploadProgress !== null && uploadingFileNames.length > 0 && !pendingUserTurn && (
                      <div className="flex flex-col items-end">
                        <div className="max-w-[94%] sm:max-w-[90%] break-words rounded-2xl px-3.5 sm:px-4 py-3 text-[14.5px] leading-relaxed bg-[#030304] backdrop-blur-md text-white border border-[#121215]">
                          <div className="flex items-center gap-2 mb-1 text-[11px] uppercase tracking-[0.08em] text-[#686c76]">
                            <span>You</span>
                            <span>·</span>
                            <span>document</span>
                          </div>
                          <p className="leading-[1.6] whitespace-pre-wrap">
                            {`[Attached: ${uploadingFileNames.join(', ')}]`}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Immediate Optimistic User Message */}
                    {pendingUserTurn && (
                      <div className="flex flex-col items-end">
                        <div className="max-w-[94%] sm:max-w-[90%] break-words rounded-2xl px-3.5 sm:px-4 py-3 text-[14.5px] leading-relaxed bg-[#030304] backdrop-blur-md text-white border border-[#121215]">
                          <div className="flex items-center gap-2 mb-1 text-[11px] uppercase tracking-[0.08em] text-[#686c76]">
                            <span>You</span>
                            <span>·</span>
                            <span>{pendingUserTurn.source}</span>
                          </div>
                          {pendingUserTurn.source === 'voice' ? (
                            <TextReveal
                              as="p"
                              per="word"
                              preset="fade-in-blur"
                              speedReveal={getWordRevealSpeed(pendingUserTurn.text)}
                              speedSegment={1.1}
                              className="leading-[1.6] whitespace-pre-wrap"
                            >
                              {pendingUserTurn.text}
                            </TextReveal>
                          ) : (
                            <p className="leading-[1.6] whitespace-pre-wrap">{pendingUserTurn.text}</p>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Reconnectable Background Document Analysis Progress */}
                    {(uploadProgress !== null || activeConversationJob !== null) && (
                      <div className="w-full rounded-2xl bg-[#030304]/90 border border-[#1a2234] px-4 py-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <FileTextIcon className="w-4 h-4 text-[#87CEFA] shrink-0" />
                            <span className="text-[13px] font-medium text-white truncate">
                              {activeConversationJob
                                ? activeConversationJob.files
                                    .map((f) => `${f.name} (${formatFileSize(f.sizeBytes)})`)
                                    .join(', ')
                                : uploadingFileNames.join(', ')}
                            </span>
                          </div>
                          <span className="text-[11px] uppercase tracking-[0.08em] text-[#87CEFA] tabular-nums shrink-0">
                            {uploadProgress !== null && uploadProgress < 100
                              ? `Uploading · ${uploadProgress}%`
                              : activeConversationJob
                              ? `${activeConversationJob.status} · ${activeConversationJob.progress}%`
                              : 'Starting analysis…'}
                          </span>
                        </div>

                        <div className="h-[3px] w-full rounded-full bg-[#121215] overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-[#2F6BFF] to-[#87CEFA] transition-[width] duration-300"
                            style={{
                              width: `${
                                uploadProgress !== null
                                  ? uploadProgress
                                  : Math.max(12, activeConversationJob?.progress ?? 12)
                              }%`,
                            }}
                          />
                        </div>

                        <ThoughtLine
                          working={true}
                          steps={documentProgressSteps.map((s) => s.content)}
                          label={
                            uploadProgress !== null && uploadProgress < 100
                              ? `Uploading (${uploadProgress}%)…`
                              : activeConversationJob?.stage_label || 'Reading document…'
                          }
                          doneLabel="Processed in"
                          glyph="sparkle"
                          fontSize={14}
                          breathPeriod={1.6}
                          breathDepth={0.45}
                          settleDuration={350}
                          settleBlur={2}
                          collapsible
                          collapseOnSettle={false}
                          showTimer
                        />
                      </div>
                    )}

                    {/* Live ThoughtLine While Understanding Text or Voice Commands */}
                    {orbState === 'understanding' && (
                      <div className="w-full px-1 space-y-2">
                        <ThoughtLine
                          working={true}
                          steps={liveProcessSteps.map((s) => s.content)}
                          label="Thinking…"
                          doneLabel="Thought for"
                          glyph="sparkle"
                          fontSize={15}
                          breathPeriod={1.6}
                          breathDepth={0.45}
                          settleDuration={350}
                          settleBlur={2}
                          collapsible
                          collapseOnSettle
                          showTimer
                        />
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>
                )}

              </div>
            </div>
          </div>
        </div>

        {/* LAYER B (z-10): PERMANENT FLOATING GLASS IRIS ORB + SIMPLE LABEL BELOW */}
        <div className="pointer-events-none absolute inset-0 z-10">
          <div className="pointer-events-auto">
            <GlassIrisOrb
              state={effectiveOrbState}
              audioLevel={effectiveAudioLevel}
              docked={isOrbDocked}
              dockedOffsetY={dockedOffsetY}
              onClick={handleOrbClick}
              disabled={isAgentConnecting}
              agentConnected={isAgentConnected}
              compactSize={orbCompactSize}
              idleOffsetY={idleOrbOffsetY}
            />
          </div>

          {!isOrbDocked && (
            <p
              className={`pointer-events-none absolute left-1/2 -translate-x-1/2 ${
                orbCompactSize === 'xs'
                  ? 'top-[calc(50%+88px)]'
                  : orbCompactSize === 'sm'
                  ? 'top-[calc(50%+108px)]'
                  : 'top-[calc(50%+124px)] sm:top-[calc(50%+148px)]'
              } text-[12.5px] sm:text-[13px] text-[#686c76] tracking-[0.01em] whitespace-nowrap select-none`}
            >
              Speak with Agent
            </p>
          )}
        </div>
      </div>

      {/* Inline Error Message (Command Mode or ElevenLabs Agent) */}
      {(agentError || errorMessage) && (
        <div className="relative z-20 shrink-0 mt-2 max-w-[720px] mx-auto w-full rounded-xl bg-[#030304] border border-red-500/40 px-3.5 sm:px-4 py-2.5 text-[13px] text-red-300 flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{agentError || errorMessage}</span>
          <button
            type="button"
            onClick={() => {
              setAgentError(null);
              setErrorMessage(null);
            }}
            className="w-8 h-8 -mr-1 rounded-md inline-flex items-center justify-center text-[#686c76] hover:text-white cursor-pointer shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Docked Controls While ElevenLabs Agent Session is Active */}
      {isAgentActive && orbState !== 'listening' && (
        <div className="relative z-20 shrink-0 pt-2.5 sm:pt-3 flex flex-col items-center gap-2.5">
          <div className="w-44 h-[2px] bg-[#121215] rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#2F6BFF] to-[#5A4CF5] transition-[width] duration-75"
              style={{ width: `${Math.max(8, Math.round(agentAudioLevel * 100))}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
            {isAgentConnected && (
              <button
                type="button"
                onClick={() => setUserAgentMicMuted((prev) => !prev)}
                className="min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-white/[0.16] bg-white/[0.06] backdrop-blur-xl px-4 py-2 text-[13px] text-white hover:bg-white/[0.12] transition-colors cursor-pointer"
              >
                {userAgentMicMuted ? (
                  <>
                    <MicOff className="w-3.5 h-3.5 text-amber-300" />
                    Unmute Mic
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5 text-[#87CEFA]" />
                    Mute Mic
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={handleStopAgentSession}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/15 backdrop-blur-xl px-4 py-2 text-[13px] text-red-200 hover:bg-red-500/25 transition-colors cursor-pointer"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              {isAgentConnecting ? 'Cancel' : 'End Conversation'}
            </button>
          </div>
        </div>
      )}

      {/* Voice Controls Docked Above Composer While Listening in Voice Command Mode */}
      {orbState === 'listening' && !isEditingTranscript && (
        <div className="relative z-20 shrink-0 pt-2.5 sm:pt-3 flex flex-col items-center gap-2.5">
          <div className="w-44 h-[2px] bg-[#121215] rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#2F6BFF] to-[#5A4CF5] transition-[width] duration-75"
              style={{ width: `${Math.max(6, Math.round(audioLevel * 100))}%` }}
            />
          </div>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={isSubmittingDictate}
              onClick={() => void stopListening('edit')}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-[#121215] bg-[#030304] px-4 py-2 text-[13px] text-white hover:bg-[#060608] transition-colors cursor-pointer disabled:opacity-50"
            >
              <Pencil className="w-3.5 h-3.5" />
              Stop &amp; Edit
            </button>
          </div>
        </div>
      )}

      {/* Bottom Clean Type / Speak Composer + Live Typed Calculator Strip */}
      {!isEditingTranscript && (
        <div className="relative z-20 shrink-0 w-full max-w-[720px] mx-auto pt-3">
          <LiveCalculator
            calculation={liveCalc}
            currency={currency}
            variant="composer"
            editingStepId={editingCalcStepId}
            stepDraftValue={calcStepDraftVal}
            onStepDraftChange={setCalcStepDraftVal}
            onStartEditStep={(stepId, initialValue) => {
              setEditingCalcStepId(stepId);
              setCalcStepDraftVal(initialValue);
            }}
            onSaveEditStep={handleSaveCalcStepEdit}
            onRemoveStep={handleRemoveCalcStep}
          />

          {otherActiveJobs.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#04060a]/90 border border-white/[0.08] px-3 py-1.5 text-[12px] text-[#9ea3b0]">
              <span className="inline-flex items-center gap-2 truncate">
                <LoaderCircleIcon className="w-3.5 h-3.5 text-[#87CEFA] animate-spin shrink-0" />
                <span className="truncate">
                  {otherActiveJobs[0].files.map((f) => f.name).join(', ') || 'Document'} ·{' '}
                  {otherActiveJobs[0].stage_label} ({otherActiveJobs[0].progress}%)
                </span>
              </span>
              {otherActiveJobs[0].conversation_id && (
                <button
                  type="button"
                  onClick={() =>
                    onNavigateSection('conversation', otherActiveJobs[0].conversation_id ?? undefined)
                  }
                  className="text-[#87CEFA] hover:underline shrink-0 cursor-pointer"
                >
                  Open
                </button>
              )}
            </div>
          )}

          <input
            ref={composerFileInputRef}
            type="file"
            accept="application/pdf,.pdf,image/*,image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => void handleComposerAttach(e)}
          />
          <form ref={composerFormRef} onSubmit={handleTextSubmit}>
            <InputGroup shineBorder shineColor="rgba(255, 255, 255, 0.22)" shineDuration={14}>
              {uploadCards.length > 0 && (
                <InputGroupAddon align="block-start" className="flex-wrap gap-2">
                  {uploadCards.map((card) => {
                    const linkedJob = card.jobId
                      ? backgroundJobs.find((j) => j.id === card.jobId)
                      : undefined;
                    const effectiveFailed =
                      card.status === 'failed' || linkedJob?.status === 'failed';
                    const effectiveError = card.error || linkedJob?.error;
                    const isUploadingCard = card.status === 'uploading';
                    const isJobRunning =
                      Boolean(linkedJob) &&
                      linkedJob?.status !== 'completed' &&
                      linkedJob?.status !== 'failed';
                    const isComplete = linkedJob?.status === 'completed';

                    return (
                      <div
                        key={card.id}
                        className={`flex items-center gap-2.5 rounded-xl border px-2.5 py-2 max-w-full sm:max-w-[340px] ${
                          effectiveFailed
                            ? 'bg-red-500/[0.07] border-red-500/35'
                            : isComplete
                            ? 'bg-emerald-500/[0.06] border-emerald-500/30'
                            : 'bg-[#07080c] border-white/[0.12]'
                        }`}
                      >
                        <div className="w-9 h-9 rounded-lg bg-[#0c0e14] border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
                          {card.previewUrl ? (
                            <img
                              src={card.previewUrl}
                              alt={card.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center leading-none">
                              <FileTextIcon
                                className={`w-4 h-4 ${
                                  card.isPdf ? 'text-[#87CEFA]' : 'text-[#9ea3b0]'
                                }`}
                              />
                              <span className="text-[8px] font-semibold tracking-wider text-[#87CEFA] mt-0.5">
                                {card.fileTypeLabel}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[12.5px] font-medium text-white truncate">
                              {card.name}
                            </span>
                            <span className="text-[10.5px] uppercase tracking-wider text-[#686c76] shrink-0">
                              {card.fileTypeLabel}
                              {card.sizeBytes > 0 ? ` · ${formatFileSize(card.sizeBytes)}` : ''}
                            </span>
                          </div>

                          {(isUploadingCard || isJobRunning) && (
                            <div className="space-y-1">
                              <div className="h-[2.5px] w-full rounded-full bg-white/[0.08] overflow-hidden">
                                <div
                                  className="h-full bg-gradient-to-r from-[#2F6BFF] to-[#87CEFA] transition-[width] duration-200"
                                  style={{
                                    width: `${
                                      isUploadingCard
                                        ? card.progress
                                        : Math.max(15, linkedJob?.progress ?? 20)
                                    }%`,
                                  }}
                                />
                              </div>
                              <p className="text-[11px] text-[#87CEFA] truncate tabular-nums">
                                {isUploadingCard
                                  ? `Uploading ${card.progress}%`
                                  : `Uploaded · ${linkedJob?.stage_label || 'Analyzing…'} (${linkedJob?.progress ?? 0}%)`}
                              </p>
                            </div>
                          )}

                          {!isUploadingCard && !isJobRunning && !effectiveFailed && (
                            <p className="text-[11px] text-emerald-300 flex items-center gap-1 truncate">
                              <Check className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {isComplete
                                  ? linkedJob && linkedJob.pending_count > 0
                                    ? `Uploaded · ${linkedJob.pending_count} ready to Confirm & Save`
                                    : 'Uploaded · Analysis complete'
                                  : 'Uploaded · Starting analysis'}
                              </span>
                            </p>
                          )}

                          {effectiveFailed && (
                            <p className="text-[11px] text-red-300 flex items-center gap-1 truncate" title={effectiveError || undefined}>
                              <CircleAlertIcon className="w-3 h-3 shrink-0" />
                              <span className="truncate">{effectiveError || 'Upload failed'}</span>
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              replaceUploadCard(card.id);
                            }}
                            aria-label={`Replace ${card.name}`}
                            title="Replace file"
                            className="w-8 h-8 sm:w-6 sm:h-6 rounded-md flex items-center justify-center text-[#9ea3b0] hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
                          >
                            <RefreshCcwIcon className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              removeUploadCard(card.id);
                            }}
                            aria-label={`Remove ${card.name}`}
                            title={isUploadingCard ? 'Cancel upload' : 'Remove'}
                            className="w-8 h-8 sm:w-6 sm:h-6 rounded-md flex items-center justify-center text-[#9ea3b0] hover:text-red-300 hover:bg-red-500/15 transition-colors cursor-pointer"
                          >
                            <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </InputGroupAddon>
              )}

              <div className="relative w-full">
                <InputGroupTextarea
                  value={typedInput}
                  onChange={(e) => setTypedInput(e.target.value)}
                  data-composer-textarea="true"
                  placeholder=""
                  aria-label="Ask, calculate or speak in your own language..."
                  disabled={orbState === 'understanding'}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      if (orbStateRef.current === 'listening' && !typedInput.trim()) {
                        void stopListeningRef.current('submit');
                        return;
                      }
                      composerFormRef.current?.requestSubmit();
                    }
                  }}
                  className="p-3"
                />
                <PromptPlaceholder
                  visible={typedInput.length === 0}
                  rotating={
                    typedInput.length === 0 && orbState === 'idle' && !isAgentActive
                  }
                />
              </div>
              <InputGroupAddon align="block-end">
                <InputGroupButton
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  className="rounded-full"
                  aria-label="Attach image or PDF"
                  disabled={uploadProgress !== null}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    replacingCardIdRef.current = null;
                    composerFileInputRef.current?.click();
                  }}
                >
                  <PaperclipIcon />
                </InputGroupButton>
                <VoicePill
                  accentColor="#ffffff"
                  iconColor="#ffffff"
                  background="#000000"
                  size={30}
                  shape="pill"
                  reach={8}
                  showTime
                  waveform
                  slideToCancel
                  cancelDistance={64}
                  attack={40}
                  release={240}
                  sensitivity={1}
                  floor={0.1}
                  openDuration={200}
                  pressScale={0.95}
                  mode="auto"
                  holdAfter={300}
                  reactive="simulated"
                  disabled={orbState === 'understanding' || isSubmittingDictate}
                  active={orbState === 'listening' && !isSubmittingDictate}
                  ariaLabel="Dictate"
                  idleLabel="Dictate"
                  shineBorder
                  shineColor="white"
                  shineDuration={8}
                  className="ml-auto"
                  onStart={() => handleVoicePillStart()}
                  onStop={handleVoicePillStop}
                />
                <InputGroupButton
                  type="submit"
                  size="icon-sm"
                  variant="default"
                  className="rounded-full"
                  disabled={!canSendComposer}
                  aria-label="Send"
                >
                  <ArrowUpIcon />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </div>
      )}

      {/* Edit User Message Dialog (Esc closes, Save updates & re-runs) */}
      <Dialog
        open={Boolean(editingUserMsg)}
        onOpenChange={(open) => {
          if (!open) setEditingUserMsg(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Message</DialogTitle>
            <DialogDescription>
              Update your prompt and re-run SuniO from this turn. Press Esc to cancel.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleConfirmEditUserMessage(e)} className="mt-4 space-y-3">
            <textarea
              value={editUserMsgDraft}
              onChange={(e) => setEditUserMsgDraft(e.target.value)}
              rows={4}
              className="w-full rounded-xl bg-[#000000] border border-[#121215] px-3.5 py-2.5 text-[16px] sm:text-[14.5px] text-white placeholder:text-[#686c76]/70 focus:outline-none focus:border-[#2F6BFF] resize-none scroll-fade scrollbar-none"
              placeholder="Edit your request..."
            />
            <DialogFooter>
              <DialogClose>
                <button
                  type="button"
                  className="px-3.5 py-2 rounded-lg text-[13px] text-[#52555e] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </DialogClose>
              <button
                type="submit"
                disabled={!editUserMsgDraft.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13px] font-medium hover:bg-[#5A4CF5] transition-colors disabled:opacity-40 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Save &amp; Re-run
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function HomeAssistant(props: HomeAssistantProps) {
  const [agentMicMuted, setAgentMicMuted] = useState(false);
  return (
    <ConversationProvider isMuted={agentMicMuted}>
      <HomeAssistantStage
        {...props}
        agentMicMuted={agentMicMuted}
        onSetAgentMicMuted={setAgentMicMuted}
      />
    </ConversationProvider>
  );
}
