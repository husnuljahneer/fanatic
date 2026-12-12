import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { BADGE_MAX, BLOCK_CATALOG, DEFAULT_DESIGN, DESIGN_TEMPLATES, HANDLE_PATTERN, NATIVE_PAID_TYPES, OFFER_BADGES, SELLABLE_TYPES, SOCIAL_PLATFORMS, designVariables, offerPricing, templateDesign, normalizeDesign, normalizeSocialLinks, normalizeWebUrl, sanitizeSlugInput, slugify, socialUrlMatchesPlatform, validateCreatorPage } from './storefront.js';
import { STRUCTURE_TYPES, isStructureBlock, scheduleState, supportsLinkExtras } from './storefront.js';
import { DesignEditor, HistoryTools, ImageInput, LinkExtrasFields, Segmented, StructureFields, TemplateExample, TemplatePreviewCard, designWithTemplate, useDraftHistory } from './design-studio.jsx';
import { historyShortcut, isTextEditable } from './history.js';
import { BUFFER_OPTIONS, DURATION_OPTIONS, NOTICE_OPTIONS, WEEKDAYS, WINDOW_OPTIONS, createDefaultAvailability, dateTimeInputToISOString, formatDateTimeInput, getBrowserTimezone, listTimezones, normalizeAvailability } from './appointments.js';
import { formatLeadsCsv, trackedLink } from './dashboard.js';
import { SetupScreen, SocialIcon, StorefrontPreview, isWebinarEnded, typeDetails } from './storefront-view.jsx';
import { CopyButton, ErrorBoundary, LoadingScreen, TimezoneSelect, copyText, downloadCsv, loadErrorMessage, useDialog, useTheme } from './ui.jsx';
import { AppointmentsView, ContactsView, DeviceFrame, HomeView, IncomeView, InsightsView, SettingsView, WebinarsView, getSetupChecklist, setupProgress } from './studio-views.jsx';
import { CommandMenu, NotificationsMenu, SHARE_TARGETS, ShareMenu, isMac, useActivity } from './studio-chrome.jsx';
import { MEMBERSHIP_PICKER_TYPES, MembershipBlockFields } from './membership-views.jsx';
import { CommerceBlockFields, DiscountsView, QuestionsView, InvoicesPanel, TaxSettingsPanel } from './commerce-views.jsx';
import { MembersView } from './membership-views.jsx';
import { FEATURES } from './features.js';

// Views opened on demand load as their own chunks, so the studio's first load stays small.
const lazyNamed = (load, name) => lazy(() => load().then((module) => ({ default: module[name] })));
const loadEmail = () => import('./email-views.jsx');
const loadGrowth = () => import('./growth-views.jsx');
const loadIntegrations = () => import('./integrations-view.jsx');
const BroadcastsView = lazyNamed(loadEmail, 'BroadcastsView');
const EmailSettingsPanel = lazyNamed(loadEmail, 'EmailSettingsPanel');
const DomainSettingsPanel = lazyNamed(loadGrowth, 'DomainSettingsPanel');
const MediaKitView = lazyNamed(loadGrowth, 'MediaKitView');
const PixelSettingsPanel = lazyNamed(loadGrowth, 'PixelSettingsPanel');
const QrButton = lazyNamed(loadGrowth, 'QrButton');
const InstagramAutoDmView = lazyNamed(loadIntegrations, 'InstagramAutoDmView');
const IntegrationsView = lazyNamed(loadIntegrations, 'IntegrationsView');
const AiDesignAssistant = lazyNamed(() => import('./ai-assistant.jsx'), 'AiDesignAssistant');
const SectionLoading = () => <p className="settings-help section-loading" role="status">Loading…</p>;
// The integration views read and clear ?integration=… themselves; this only picks the section to open.
const integrationReturn = () => {
  const params = new URLSearchParams(window.location.search);
  const provider = params.get('integration');
  return provider === 'google' || provider === 'instagram' ? { provider, result: params.get('result') } : null;
};
import { BlockIcon, Icon, Logo } from './icons.jsx';
import './styles/studio.css';
import { createSupabaseClient } from './supabase.js';

export const initialBlocks = [
  { id: 'profile', type: 'hero', label: 'Profile', title: 'My Studio', copy: 'Tell visitors what you make and why it matters.', active: true },
];

export const authPreviewBlocks = [
  { id: 'auth-profile', type: 'hero', label: 'Profile', title: 'Maya Sen', copy: 'Stories, sounds, and small things made with care.', active: true },
  { id: 'auth-podcast', type: 'podcast', label: 'Podcast', title: 'A room of my own', copy: 'Conversations about making a creative life.', active: true },
  { id: 'auth-booking', type: 'booking', label: 'Calendar invite', title: 'Book a studio chat', copy: 'Choose a time to talk through your next idea.', active: true },
];

export const PREVIEW_DEVICES = [
  { value: 'Mobile', label: 'Phone', icon: 'phone' },
  { value: 'Tablet', label: 'Tablet', icon: 'tablet' },
  { value: 'Desktop', label: 'Web', icon: 'monitor' },
];

export function PreviewDeviceSelector({ preview, onChange, label, showLabels = true }) {
  return <div className="segmented segmented-sm" role="group" aria-label={label}>
    {PREVIEW_DEVICES.map((device) => <button
      key={device.value}
      type="button"
      aria-pressed={preview === device.value}
      aria-label={showLabels ? undefined : device.label}
      title={device.label}
      className={preview === device.value ? 'active' : ''}
      onClick={() => onChange(device.value)}
    ><Icon name={device.icon} size={15} />{showLabels && <span>{device.label}</span>}</button>)}
  </div>;
}

// The design editor and shared editor controls live in design-studio.jsx; re-exported so existing imports keep working.
export { DesignEditor, ImageInput, Segmented, TemplateExample, TemplatePreviewCard };

function ThemeSwitch({ theme, onChange }) {
  const options = [['system', 'monitor', 'System theme'], ['light', 'sun', 'Light theme'], ['dark', 'moon', 'Dark theme']];
  return <div className="theme-switch" role="group" aria-label="Studio theme">{options.map(([value, icon, label]) => <button key={value} type="button" aria-pressed={theme === value} aria-label={label} title={label} className={theme === value ? 'active' : ''} onClick={() => onChange(value)}><Icon name={icon} size={15} /></button>)}</div>;
}

// Sections behind a feature flag only appear once their integration is set up (src/features.js).
const STUDIO_NAV = [
  { label: '', items: [['Home', 'home'], ['Storefront', 'storefront'], ['Landing pages', 'file']] },
  { label: 'Sell', items: [['Appointments', 'calendar'], ['Webinars', 'webinar'], ['Questions', 'help'], FEATURES.memberships && ['Members', 'heart'], ['Discount codes', 'tag'], ['Income', 'wallet']].filter(Boolean) },
  { label: 'Audience', items: [['Contacts', 'users'], ['Leads', 'inbox'], ['Insights', 'chart']] },
  { label: 'Grow', items: [['Email', 'mail'], FEATURES.instagramAutoDm && ['Instagram AutoDM', 'zap'], ['Media kit', 'star'], ['Integrations', 'bolt']].filter(Boolean) },
];
const SECTION_ICONS = Object.fromEntries([...STUDIO_NAV.flatMap((group) => group.items), ['Settings', 'settings']]);
const OWN_HANDLES_KEY = 'fanatic:own-handles';

function rememberOwnHandles(handles) {
  try {
    const current = JSON.parse(localStorage.getItem(OWN_HANDLES_KEY) || '[]');
    const next = [...new Set([...handles.filter(Boolean), ...(Array.isArray(current) ? current : [])])].slice(0, 20);
    localStorage.setItem(OWN_HANDLES_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable (private mode): visits are counted, nothing else breaks
  }
}

const snapshotOf = (blocks, socialLinks, design) => JSON.stringify({ blocks, socialLinks, design });

// Block list headline: text blocks show their words, dividers their style.
function blockHeadline(block) {
  if (block.type === 'text') return String(block.copy || '').split('\n').find((line) => line.trim()) || 'Empty text';
  if (block.type === 'divider') return { dots: 'Dots', space: 'Space' }[block.variant] || 'Line';
  return block.title || 'Untitled';
}

function scheduleBadge(block) {
  if (!supportsLinkExtras(block)) return null;
  const state = scheduleState(block);
  if (state === 'scheduled') return <em className="badge badge-scheduled">Scheduled</em>;
  if (state === 'expired') return <em className="badge badge-expired">Expired</em>;
  return null;
}

export function CreatorStudio() {
  const supabase = useMemo(() => createSupabaseClient(), []);
  const [session, setSession] = useState(null);
  const [recoveryPending, setRecoveryPending] = useState(
    () => new URLSearchParams(window.location.search).get('type') === 'recovery' || window.location.hash.includes('type=recovery'),
  );
  const [authLoading, setAuthLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  // Coming back from Google or Instagram sign-in (?integration=…) opens the place that shows the result.
  const [section, setSection] = useState(() => {
    const returned = integrationReturn();
    if (!returned) return 'Home';
    return returned.provider === 'instagram' && returned.result === 'connected' && FEATURES.instagramAutoDm ? 'Instagram AutoDM' : 'Integrations';
  });
  const [blocks, setBlocks] = useState(initialBlocks);
  const [socialLinks, setSocialLinks] = useState([]);
  const [design, setDesign] = useState(DEFAULT_DESIGN);
  const [selected, setSelected] = useState('');
  const [editorTab, setEditorTab] = useState('content');
  const [showAdd, setShowAdd] = useState(false);
  const [preview, setPreview] = useState('Mobile');
  const [notice, setNotice] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [appointments, setAppointments] = useState([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [appointmentsError, setAppointmentsError] = useState('');
  const [appointmentAction, setAppointmentAction] = useState('');
  const [settingsError, setSettingsError] = useState('');
  const [settingsNotice, setSettingsNotice] = useState('');
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [handleClaim, setHandleClaim] = useState(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [payout, setPayout] = useState(null);
  const [dragId, setDragId] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const [orderMessage, setOrderMessage] = useState('');
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [signOutArmed, setSignOutArmed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [designPanel, setDesignPanel] = useState('templates');
  const [previewOverride, setPreviewOverride] = useState(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [scrollTarget, setScrollTarget] = useState('');
  // Undo/redo covers blocks, socials and design; loading a page resets it.
  const history = useDraftHistory({ blocks, socialLinks, design }, (snapshot) => {
    setBlocks(snapshot.blocks);
    setSocialLinks(snapshot.socialLinks);
    setDesign(snapshot.design);
  });
  const activity = useActivity(supabase, session?.user?.id, blocks);
  const draftSnapshot = useMemo(() => snapshotOf(blocks, socialLinks, design), [blocks, socialLinks, design]);
  const previewContent = useMemo(() => ({ blocks, socialLinks, handle: profile?.handle }), [blocks, socialLinks, profile?.handle]);
  const dirty = Boolean(profile) && savedSnapshot !== '' && draftSnapshot !== savedSnapshot;
  const payoutsActive = payout?.status === 'activated';
  const profileBlock = blocks.find((block) => block.type === 'hero');
  const published = Boolean(profile?.published);

  const sessionRef = useRef(null);
  const userIdRef = useRef(null);
  sessionRef.current = session;

  // Token refreshes and email/password updates emit new session objects for the same user.
  // Reset the studio only when the signed-in user actually changes, so unsaved edits survive.
  const applySession = (nextSession) => {
    setSession(nextSession);
    const nextUserId = nextSession?.user?.id ?? null;
    if (nextUserId === userIdRef.current) return;
    userIdRef.current = nextUserId;
    setProfile(null);
    setHandleClaim(null);
    setProfileLoading(Boolean(nextUserId));
  };

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return undefined;
    }

    supabase.auth.getSession()
      .then(({ data, error: sessionError }) => {
        if (sessionError) setAuthError(sessionError.message);
        applySession(data?.session ?? null);
        setAuthLoading(false);
      })
      .catch((sessionError) => {
        setAuthError(`Could not restore your sign-in: ${sessionError.message}`);
        setAuthLoading(false);
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') setRecoveryPending(true);
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
        setAuthError('');
        setAuthNotice('');
      }
      applySession(nextSession);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  const applyStorefront = (data) => {
    const nextBlocks = Array.isArray(data.blocks) ? data.blocks.map((block) => block.type === 'booking'
      ? { ...block, availability: normalizeAvailability(block.availability) }
      : block) : initialBlocks;
    const nextLinks = normalizeSocialLinks(data.social_links);
    const nextDesign = normalizeDesign(data.design);
    setProfile(data);
    setBlocks(nextBlocks);
    setSocialLinks(nextLinks);
    setDesign(nextDesign);
    setSavedSnapshot(snapshotOf(nextBlocks, nextLinks, nextDesign));
    history.reset({ blocks: nextBlocks, socialLinks: nextLinks, design: nextDesign });
  };

  useEffect(() => {
    if (profile) rememberOwnHandles([profile.handle, profile.published_handle]);
  }, [profile?.handle, profile?.published_handle]);

  // Warn before closing the tab with unsaved editor changes.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) setSignOutArmed(false);
  }, [dirty]);

  // ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y) in the page editor. Typing in a field keeps the browser's own undo.
  const { undo: undoDraft, redo: redoDraft } = history;
  useEffect(() => {
    if (section !== 'Storefront') return undefined;
    const onKeyDown = (event) => {
      const action = historyShortcut(event);
      if (!action || isTextEditable(event.target) || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      if (action === 'undo') undoDraft();
      else redoDraft();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [section, undoDraft, redoDraft]);

  // A block picked in the preview opens in the Content tab: bring its editor into view.
  useEffect(() => {
    if (!scrollTarget) return undefined;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector(`[data-editor-block="${CSS.escape(scrollTarget)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setScrollTarget('');
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollTarget, editorTab, selected]);

  // ⌘K / Ctrl+K opens the command menu anywhere in the studio.
  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Success toasts fade on their own; errors stay until dismissed.
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function insertStorefront(user, handle) {
    const metadata = user.user_metadata ?? {};
    const displayName = String(metadata.display_name || user.email?.split('@')[0] || 'My Studio').trim().slice(0, 80) || 'My Studio';
    const { data, error: createError } = await supabase
      .from('creator_storefronts')
      .insert({
        id: user.id,
        handle,
        display_name: displayName,
        bio: 'Tell visitors what you make and why it matters.',
        blocks: initialBlocks.map((block) => ({ ...block, title: displayName })),
        social_links: normalizeSocialLinks(metadata.social_links),
        design: NEW_PAGE_DESIGN,
      })
      .select()
      .single();
    if (!createError) return { data };
    // A concurrent load (StrictMode double effect, second tab) may have created the row already.
    if (createError.code === '23505') {
      const { data: existing } = await supabase.from('creator_storefronts').select('*').eq('id', user.id).maybeSingle();
      if (existing) return { data: existing };
    }
    return { error: createError };
  }

  const userId = session?.user?.id;
  useEffect(() => {
    const currentUser = sessionRef.current?.user;
    if (!userId || !currentUser || !supabase) return undefined;
    let active = true;
    setProfileLoading(true);
    setError('');

    async function loadProfile() {
      try {
        const { data, error: readError } = await supabase
          .from('creator_storefronts')
          .select('*')
          .eq('id', userId)
          .maybeSingle();

        if (!active) return;
        if (readError) {
          setError(loadErrorMessage('your storefront', readError));
          setProfileLoading(false);
          return;
        }

        if (data) {
          applyStorefront(data);
          setProfileLoading(false);
          return;
        }

        const metadata = currentUser.user_metadata ?? {};
        const fallbackName = metadata.display_name || currentUser.email?.split('@')[0] || '';
        const handle = slugify(metadata.handle || '') || slugify(fallbackName) || `creator-${userId.slice(0, 8)}`;
        const { data: created, error: createError } = await insertStorefront(currentUser, handle);

        if (!active) return;
        if (!createError) {
          applyStorefront(created);
        } else if (['23505', '23514'].includes(createError.code)) {
          // The signup handle was taken (or invalid) by the time the row was created.
          setHandleClaim({
            suggested: handle,
            busy: false,
            error: createError.code === '23505'
              ? `The page address “${handle}” is already taken. Choose another one to finish setting up.`
              : 'Choose a page address with 3-30 letters, numbers, or hyphens.',
          });
        } else {
          setError(`Could not create your storefront: ${createError.message}`);
        }
        setProfileLoading(false);
      } catch (requestError) {
        if (!active) return;
        setError(`Could not load or create your storefront: ${requestError.message}`);
        setProfileLoading(false);
      }
    }

    loadProfile();
    return () => { active = false; };
  }, [userId, supabase]);

  useEffect(() => {
    if (!userId || !supabase) return undefined;
    let active = true;
    supabase.from('creator_payout_accounts')
      .select('status,requirements,legal_name,bank_account_last4,bank_ifsc,activated_at')
      .eq('creator_id', userId)
      .maybeSingle()
      .then(({ data }) => {
        // Missing table (payments migration not applied) reads as "not set up".
        if (active) setPayout(data ?? { status: 'not_started' });
      });
    return () => { active = false; };
  }, [userId, supabase]);

  async function claimHandle(value) {
    const handle = slugify(value);
    if (!HANDLE_PATTERN.test(handle)) {
      setHandleClaim((current) => ({ ...current, error: 'Choose a page address with 3-30 letters, numbers, or hyphens.' }));
      return;
    }
    setHandleClaim((current) => ({ ...current, busy: true, error: '' }));
    try {
      const { data, error: createError } = await insertStorefront(session.user, handle);
      if (createError) {
        setHandleClaim((current) => ({
          ...current,
          busy: false,
          error: createError.code === '23505'
            ? `The page address “${handle}” is already taken. Choose another one.`
            : `Could not create your storefront: ${createError.message}`,
        }));
        return;
      }
      applyStorefront(data);
      setHandleClaim(null);
    } catch (requestError) {
      setHandleClaim((current) => ({ ...current, busy: false, error: `Could not create your storefront: ${requestError.message}` }));
    }
  }

  async function checkHandleAvailable(handle) {
    const { data, error: rpcError } = await supabase.rpc('is_creator_handle_available', { p_handle: handle });
    if (rpcError) throw rpcError;
    return data === true;
  }

  useEffect(() => {
    if (!['Home', 'Appointments'].includes(section) || !session?.user || !supabase) return undefined;
    let active = true;
    setAppointmentsLoading(true);
    setAppointmentsError('');
    supabase.from('appointments')
      .select('id,block_id,title,customer_name,customer_email,customer_note,starts_at,ends_at,timezone,status,is_paid,cancelled_by,created_at')
      .eq('creator_id', session.user.id)
      .in('status', ['confirmed', 'cancelled'])
      .order('starts_at', { ascending: false })
      .limit(500)
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setAppointmentsError(loadErrorMessage('appointments', readError));
        else setAppointments(data || []);
        setAppointmentsLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setAppointmentsError(loadErrorMessage('appointments', requestError));
        setAppointmentsLoading(false);
      });
    return () => { active = false; };
  }, [section, session?.user?.id, supabase]);

  const updateBlock = (id, patch) => setBlocks((current) => current.map((block) => block.id === id ? { ...block, ...patch } : block));
  const updateDesign = (patch) => setDesign((current) => {
    const updated = normalizeDesign({ ...current, ...patch });
    // Image fields keep what's typed (a half-pasted link) until it's valid.
    for (const key of ['avatarUrl', 'heroImage', 'backgroundImage']) {
      if (Object.hasOwn(patch, key)) updated[key] = patch[key];
    }
    return updated;
  });
  const updateSocialLink = (id, patch) => setSocialLinks((current) => current.map((link) => link.id === id ? { ...link, ...patch } : link));

  const addBlock = (type) => {
    const item = typeDetails(type);
    if (!item) return;
    const id = crypto.randomUUID();
    // Structure blocks carry only what they render: no link, price or access fields.
    const next = STRUCTURE_TYPES.includes(type) ? {
      id,
      type,
      label: item.label,
      title: item.title,
      copy: item.copy,
      ...(type === 'divider' ? { variant: 'line' } : {}),
      active: true,
    } : {
      id,
      type,
      label: item.label,
      title: item.title,
      copy: item.copy,
      url: '',
      imageUrl: '',
      price: '',
      access: 'free',
      ...(type === 'booking' ? { availability: createDefaultAvailability(profile?.timezone || getBrowserTimezone()), location: '', meetingUrl: '' } : {}),
      ...(type === 'download' ? { filePath: '', fileName: '', fileSize: 0 } : {}),
      ...(type === 'webinar' ? {
        startsAt: '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        capacity: 50,
        meetingUrl: '',
        replayUrl: '',
      } : {}),
      ...(type === 'testimonial' ? { role: '', rating: 5 } : {}),
      ...(type === 'membership' ? { access: 'paid', yearlyPrice: '', points: '', communityUrl: '', memberCap: '' } : {}),
      disclosure: type === 'affiliate' ? 'Affiliate link. I may earn a commission.' : '',
      active: true,
    };
    setBlocks((current) => [...current, next]);
    setSelected(id);
    setEditorTab('content');
    setShowAdd(false);
    setScrollTarget(id);
  };

  const announce = (message) => {
    setOrderMessage('');
    window.requestAnimationFrame(() => setOrderMessage(message));
  };

  // Moves among content blocks only; the profile block stays first.
  const moveBlock = (id, delta) => setBlocks((current) => {
    const index = current.findIndex((block) => block.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= current.length || current[target].type === 'hero') return current;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    announce(`${current[index].title || current[index].label} moved to position ${target + 1} of ${current.length}.`);
    return next;
  });

  const moveBlockTo = (fromId, toId) => setBlocks((current) => {
    const from = current.findIndex((block) => block.id === fromId);
    const to = current.findIndex((block) => block.id === toId);
    if (from < 0 || to < 0 || from === to || current[to].type === 'hero') return current;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    announce(`${moved.title || moved.label} moved to position ${to + 1} of ${current.length}.`);
    return next;
  });

  const duplicateBlock = (id) => {
    const source = blocks.find((block) => block.id === id);
    if (!source || source.type === 'hero') return;
    const copy = { ...structuredClone(source), id: crypto.randomUUID(), title: `${source.title || source.label} (copy)`.slice(0, 80) };
    setBlocks((current) => {
      const index = current.findIndex((block) => block.id === id);
      return [...current.slice(0, index + 1), copy, ...current.slice(index + 1)];
    });
    setSelected(copy.id);
  };

  const addSocialLink = () => {
    const id = crypto.randomUUID();
    setSocialLinks((current) => [...current, { id, platform: 'Instagram', url: '' }]);
  };

  // A palette recolours everything, so custom button and title colours give way to it.
  const setPreset = (preset) => setDesign((current) => normalizeDesign({
    ...current,
    background: preset.background,
    text: preset.text,
    surface: preset.surface,
    accent: preset.accent,
    buttonColor: '',
    buttonTextColor: '',
    titleColor: '',
  }));

  const setTemplate = (template) => setDesign((current) => ({
    ...designWithTemplate(current, template),
    avatarUrl: current.avatarUrl,
    heroImage: current.heroImage,
  }));

  // Back to the published page. Private links (meeting, community) are stripped from published
  // blocks, so they come from the draft, and meeting links from creator_webinar_details when readable.
  // Undo brings the draft back.
  async function revertToLive() {
    setConfirmRevert(false);
    if (!Array.isArray(profile?.published_blocks)) return;
    const draftById = new Map(blocks.map((block) => [block.id, block]));
    const meetingLinks = new Map(blocks.filter((block) => block.meetingUrl).map((block) => [block.id, block.meetingUrl]));
    try {
      const { data, error: readError } = await supabase.from('creator_webinar_details').select('block_id,meeting_url').eq('creator_id', session.user.id);
      if (!readError) for (const row of data || []) if (row.meeting_url) meetingLinks.set(row.block_id, row.meeting_url);
    } catch {
      // keep the draft's links
    }
    const nextBlocks = profile.published_blocks.map((block) => {
      let next = block.type === 'booking' ? { ...block, availability: normalizeAvailability(block.availability) } : block;
      if (['webinar', 'booking'].includes(next.type) && meetingLinks.has(next.id)) next = { ...next, meetingUrl: meetingLinks.get(next.id) };
      const draft = draftById.get(next.id);
      if (draft?.communityUrl && !next.communityUrl) next = { ...next, communityUrl: draft.communityUrl };
      return next;
    });
    setBlocks(nextBlocks);
    if (Array.isArray(profile.published_social_links)) setSocialLinks(normalizeSocialLinks(profile.published_social_links));
    if (profile.published_design) setDesign(normalizeDesign(profile.published_design));
    setSelected('');
    setNotice('Your draft now matches your live page. Undo brings your edits back.');
  }

  const selectFromPreview = (id) => {
    setEditorTab('content');
    setSelected(id);
    setScrollTarget(id);
  };
  const openHeaderEditor = () => {
    setEditorTab('design');
    setDesignPanel('header');
  };
  const editProfileBlock = () => {
    const hero = blocks.find((block) => block.type === 'hero');
    if (hero) selectFromPreview(hero.id);
  };

  const persistStorefront = async (publishChanges) => {
    if (!profile || !supabase) return;
    // Drafts save as-is so unfinished blocks never block saving; only publishing validates.
    const validationMessage = publishChanges ? validateCreatorPage(blocks, socialLinks, { payoutsActive }) : '';
    if (validationMessage) {
      setError(validationMessage);
      setNotice('');
      return;
    }
    if (design.avatarUrl && !normalizeWebUrl(design.avatarUrl)) {
      setError('Use a valid web address for your profile image.');
      setNotice('');
      return;
    }
    if (design.heroImage && !normalizeWebUrl(design.heroImage)) {
      setError('Use a valid web address for your cover image.');
      setNotice('');
      return;
    }
    if (design.backgroundImage && !normalizeWebUrl(design.backgroundImage)) {
      setError('Use a valid web address for your background photo.');
      setNotice('');
      return;
    }

    setBusy(true);
    setNotice('');
    setError('');
    const snapshotAtSave = draftSnapshot;
    const safeDesign = normalizeDesign(design);
    const displayName = profileBlock?.title?.trim() || 'My Studio';
    const bio = profileBlock?.copy?.trim() || '';
    const updates = {
      display_name: displayName,
      bio,
      theme: safeDesign.background.toLowerCase() === '#26332d' ? 'ink' : 'paper',
      blocks,
      social_links: socialLinks,
      design: safeDesign,
    };

    try {
      // Drafts are plain column updates. Publishing is a server-side copy of the saved draft
      // (publish_creator_storefront), which also syncs private webinar links. Meeting links
      // therefore change only on publish, and published_* columns are never client-written.
      const { data: saved, error: saveError } = await supabase
        .from('creator_storefronts')
        .update(updates)
        .eq('id', session.user.id)
        .select()
        .single();
      if (saveError) throw saveError;
      setSavedSnapshot(snapshotAtSave);

      let result = saved;
      if (publishChanges) {
        const { data: publishedRow, error: publishError } = await supabase.rpc('publish_creator_storefront');
        if (publishError) {
          setProfile(saved);
          setError(`Your draft was saved, but it could not be published: ${publishError.message}`);
          return;
        }
        result = publishedRow;
      }

      setProfile(result);
      setNotice(publishChanges ? 'Your page is live.' : result.published ? 'Draft saved. Publish to update your live page.' : 'Draft saved.');
    } catch (requestError) {
      setError(`Could not ${publishChanges ? 'publish' : 'save'} your page: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  };

  async function handleAuth(mode, values) {
    if (!supabase) return;
    setAuthBusy(true);
    setAuthError('');
    setAuthNotice('');

    try {
      if (mode === 'reset') {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(values.email, {
          redirectTo: window.location.origin,
        });
        if (resetError) setAuthError(resetError.message);
        else setAuthNotice('If an account exists for that email, a password reset link is on its way.');
      } else if (mode === 'recovery') {
        const { error: passwordError } = await supabase.auth.updateUser({ password: values.password });
        if (passwordError) setAuthError(passwordError.message);
        else {
          setRecoveryPending(false);
          setAuthNotice('Your password has been updated. Sign in with your new password.');
          window.history.replaceState({}, '', window.location.pathname);
        }
      } else if (mode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: values.email,
          password: values.password,
          options: { data: {
            display_name: values.name.trim(),
            handle: slugify(values.handle),
            social_links: normalizeSocialLinks(values.socialLinks),
          } },
        });
        if (signUpError) setAuthError(signUpError.message);
        else if (!data.session) setAuthNotice('Check your email to confirm your account, then sign in.');
        else setAuthNotice('Your account is ready. Setting up your studio…');
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: values.email, password: values.password });
        if (signInError) setAuthError(signInError.message);
      }
    } catch (requestError) {
      setAuthError(`Authentication failed: ${requestError.message}`);
    } finally {
      setAuthBusy(false);
    }
  }

  async function unpublishStorefront() {
    setBusy(true);
    setError('');
    setNotice('');
    const { data, error: unpublishError } = await supabase.rpc('unpublish_creator_storefront');
    setBusy(false);
    setConfirmUnpublish(false);
    if (unpublishError) setError(`Could not unpublish your page: ${unpublishError.message}`);
    else {
      setProfile(data);
      setNotice('Your page is offline. Visitors see “This page isn’t live yet.” Publish again anytime.');
    }
  }

  async function handleSignOut() {
    if (dirty && !signOutArmed) {
      setSignOutArmed(true);
      return;
    }
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) setError(`Could not sign out: ${signOutError.message}`);
      else setRecoveryPending(false);
    } catch (requestError) {
      setError(`Could not sign out: ${requestError.message}`);
    }
  }

  async function cancelAppointment(appointmentId) {
    setAppointmentAction(appointmentId);
    setAppointmentsError('');
    try {
      const { data, error: updateError } = await supabase.from('appointments')
        .update({ status: 'cancelled' })
        .eq('id', appointmentId)
        .eq('creator_id', session.user.id)
        .eq('status', 'confirmed')
        .select('id')
        .maybeSingle();
      if (updateError) setAppointmentsError(`Could not cancel this appointment: ${updateError.message}`);
      else if (!data) setAppointmentsError('This appointment is no longer available to cancel. Refresh the list.');
      else setAppointments((current) => current.map((item) => item.id === appointmentId ? { ...item, status: 'cancelled' } : item));
    } catch (requestError) {
      setAppointmentsError(`Could not cancel this appointment: ${requestError.message}`);
    } finally {
      setAppointmentAction('');
    }
  }

  async function saveCreatorSettings(values) {
    const handle = slugify(values.handle);
    if (!HANDLE_PATTERN.test(handle)) {
      setSettingsError('Choose a page address with 3-30 letters, numbers, or hyphens.');
      setSettingsNotice('');
      return;
    }

    const displayName = values.displayName.trim();
    const bio = values.bio.trim();
    if (!displayName || displayName.length > 80 || bio.length > 300) {
      setSettingsError('Enter a page name up to 80 characters and a description up to 300 characters.');
      setSettingsNotice('');
      return;
    }

    setSettingsBusy(true);
    setSettingsError('');
    setSettingsNotice('');
    try {
      // Only name, address, and description change here. On a published page they go live
      // immediately; other unpublished draft edits stay in the editor and are not saved.
      const { data, error: updateError } = await supabase.rpc('update_creator_profile_details', {
        p_handle: handle,
        p_display_name: displayName,
        p_bio: bio,
      });

      if (updateError) {
        setSettingsError(updateError.code === '23505'
          ? 'That page address is already in use. Choose another one.'
          : `Could not update your page details: ${updateError.message}`);
      } else {
        setProfile(data);
        const withHero = (list) => list.map((block) => block.type === 'hero' ? { ...block, title: displayName, copy: bio } : block);
        setBlocks((current) => withHero(current));
        setSavedSnapshot((current) => {
          if (!current) return current;
          const snapshot = JSON.parse(current);
          return JSON.stringify({ ...snapshot, blocks: withHero(snapshot.blocks) });
        });
        setSettingsNotice('Your page details have been saved.');
      }
    } catch (requestError) {
      setSettingsError(`Could not update your page details: ${requestError.message}`);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function updateAccountEmail(email) {
    const { error: updateError } = await supabase.auth.updateUser({ email });
    if (updateError) throw updateError;
  }

  async function updateAccountPassword(password) {
    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) throw updateError;
  }

  if (!supabase) return <SetupScreen />;
  if (authLoading) return <LoadingScreen label="Loading your studio…" />;
  if (recoveryPending) return <AuthScreen initialMode="recovery" onSubmit={handleAuth} busy={authBusy} notice={authNotice} error={authError} />;
  if (!session) return <AuthScreen onSubmit={handleAuth} onCheckHandle={checkHandleAvailable} busy={authBusy} notice={authNotice} error={authError} />;
  if (handleClaim) return <ClaimHandleScreen claim={handleClaim} email={session.user.email} onSubmit={claimHandle} onSignOut={handleSignOut} />;
  if (profileLoading) return <LoadingScreen label="Setting up your studio…" />;
  if (!profile) return <main className="brand-screen"><section className="brand-card"><Logo /><h1>Your studio couldn’t load.</h1><p>{error || 'No storefront profile is available for this account.'}</p><button className="publish" type="button" onClick={() => window.location.reload()}>Reload studio</button></section></main>;

  const publicUrl = `/s/${profile.handle}`;
  const liveUrl = `/s/${profile.published_handle || profile.handle}`;
  const previewDesign = previewOverride || design;
  const variables = designVariables(previewDesign);
  const avatarUrl = normalizeWebUrl(design.avatarUrl);
  const initial = (profile.display_name || 'F').trim().slice(0, 1).toUpperCase();
  const go = (next, tab) => {
    setSection(next);
    if (tab) setEditorTab(tab);
    setNavOpen(false);
  };
  const openPicker = () => { setSection('Storefront'); setEditorTab('content'); setShowAdd(true); setNavOpen(false); };
  const saveLabel = dirty ? 'Unsaved changes' : published ? 'Live' : 'Draft';
  const absoluteLiveUrl = `${window.location.origin}${liveUrl}`;
  const setup = setupProgress(getSetupChecklist({ profile, blocks, design, socialLinks, payout }));
  const upcomingCount = appointments.filter((item) => item.status === 'confirmed' && new Date(item.starts_at).getTime() >= Date.now()).length;
  const copyAndTell = async (text, message) => setNotice((await copyText(text)) ? message : 'Couldn’t copy. Your browser blocked clipboard access.');
  const commands = commandOpen ? [
    ...[...STUDIO_NAV.flatMap((group) => group.items), ['Settings', 'settings']].map(([name, icon]) => ({ id: `go-${name}`, group: 'Go to', label: name, icon, run: () => go(name) })),
    { id: 'add', group: 'Actions', label: 'Add content', icon: 'plus', keywords: 'new block booking download webinar link course', run: openPicker },
    { id: 'design', group: 'Actions', label: 'Change template, colours or fonts', icon: 'palette', keywords: 'design theme style', run: () => go('Storefront', 'design') },
    { id: 'copy', group: 'Actions', label: 'Copy page link', icon: 'copy', keywords: 'share url', run: () => copyAndTell(absoluteLiveUrl, 'Page link copied.') },
    ...SHARE_TARGETS.slice(0, 3).map((target) => ({ id: `copy-${target.source}`, group: 'Actions', label: `Copy ${target.platform} link`, iconNode: <SocialIcon platform={target.platform} size={15} />, keywords: 'share bio tracked', run: () => copyAndTell(trackedLink(absoluteLiveUrl, target.source), `${target.platform} link copied.`) })),
    published && { id: 'open', group: 'Actions', label: 'Open live page', icon: 'external', run: () => window.open(liveUrl, '_blank', 'noopener,noreferrer') },
    { id: 'payouts', group: 'Actions', label: 'Set up payouts', icon: 'wallet', keywords: 'bank upi razorpay money', run: () => go('Income') },
    ...blocks.filter((block) => block.type !== 'hero').map((block) => ({ id: `block-${block.id}`, group: 'Your content', label: block.title || block.label, hint: block.label, iconNode: <BlockIcon type={block.type} size={16} />, run: () => { setSelected(block.id); go('Storefront', 'content'); } })),
    { id: 'theme-light', group: 'Preferences', label: 'Use light theme', icon: 'sun', run: () => setTheme('light') },
    { id: 'theme-dark', group: 'Preferences', label: 'Use dark theme', icon: 'moon', run: () => setTheme('dark') },
    { id: 'theme-system', group: 'Preferences', label: 'Match system theme', icon: 'monitor', run: () => setTheme('system') },
  ].filter(Boolean) : [];

  return <div className={`app-shell ${navOpen ? 'nav-open' : ''}`}>
    <aside className="rail" aria-label="Studio">
      <div className="rail-head"><Logo /><button className="icon-button rail-close" type="button" aria-label="Close menu" onClick={() => setNavOpen(false)}><Icon name="x" /></button></div>
      <button className="rail-page" type="button" onClick={() => go('Storefront')}>
        <span className="rail-avatar">{avatarUrl ? <img src={avatarUrl} alt="" /> : initial}</span>
        <span className="rail-page-copy"><b>{profile.display_name || 'Your studio'}</b><small>/s/{profile.handle}</small></span>
        <span className={`status-dot ${published ? 'is-live' : ''}`} title={published ? 'Live' : 'Not published'}><span className="visually-hidden">{published ? 'Live' : 'Not published'}</span></span>
      </button>
      <nav className="rail-nav" aria-label="Creator studio">
        {STUDIO_NAV.map((group, index) => <div className="rail-group" key={group.label || index}>
          {group.label && <span className="rail-group-label">{group.label}</span>}
          {group.items.map(([name, icon]) => <button
            key={name}
            type="button"
            className={`nav-item ${section === name ? 'selected' : ''}`}
            aria-current={section === name ? 'page' : undefined}
            onClick={() => go(name)}
          ><Icon name={icon} /><span>{name}</span>{name === 'Storefront' && dirty && <i className="nav-dot" title="Unsaved changes" />}{name === 'Appointments' && upcomingCount > 0 && <span className="nav-count" aria-label={`${upcomingCount} upcoming`}>{upcomingCount}</span>}</button>)}
        </div>)}
      </nav>
      {!setup.done && <button className="rail-setup" type="button" onClick={() => go('Home')}>
        <span className="rail-setup-top"><b>Set up your page</b><span>{setup.complete} of {setup.total}</span></span>
        <span className="rail-setup-bar" aria-hidden="true"><i style={{ width: `${(setup.complete / setup.total) * 100}%` }} /></span>
      </button>}
      <div className="rail-bottom">
        <button type="button" className={`nav-item ${section === 'Settings' ? 'selected' : ''}`} aria-current={section === 'Settings' ? 'page' : undefined} onClick={() => go('Settings')}><Icon name="settings" /><span>Settings</span></button>
        <ThemeSwitch theme={theme} onChange={setTheme} />
        <div className="rail-user">
          <span className="rail-user-avatar">{initial}</span>
          <span className="rail-user-copy"><b>{profile.display_name || 'Creator'}</b><small>{session.user.email}</small></span>
          <button className={`icon-button ${signOutArmed ? 'is-armed' : ''}`} type="button" onClick={handleSignOut} aria-label={signOutArmed ? 'Discard edits and sign out' : 'Sign out'} title={signOutArmed ? 'Discard edits and sign out' : 'Sign out'}><Icon name="logout" size={17} /></button>
        </div>
      </div>
    </aside>
    {navOpen && <div className="rail-scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />}
    <main className={`studio section-${section.toLowerCase().replace(/\s+/g, '-')}`}>
      <header className="topbar">
        <button className="icon-button menu-button" type="button" aria-label="Open menu" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
        <div className="topbar-title">
          <span className="topbar-icon" aria-hidden="true"><Icon name={SECTION_ICONS[section] || 'home'} size={17} /></span>
          <h1>{section}</h1>
          {section === 'Storefront' && <span className={`save-state ${dirty ? 'is-dirty' : published ? 'is-live' : ''}`} role="status">{saveLabel}</span>}
        </div>
        <div className="topbar-tools">
          <button className="topbar-search" type="button" onClick={() => setCommandOpen(true)} aria-label="Search and commands" aria-keyshortcuts="Meta+K Control+K"><Icon name="search" size={15} /><span>Search</span><kbd>{isMac() ? '⌘K' : 'Ctrl K'}</kbd></button>
          <NotificationsMenu userId={session.user.id} activity={activity} onNavigate={go} />
          {section !== 'Storefront' && <ShareMenu url={absoluteLiveUrl} published={published} onPublish={() => go('Storefront')} />}
        </div>
        {section === 'Storefront' ? <div className="top-actions">
          {published && (confirmUnpublish
            ? <span className="confirm-inline"><span>Take your page offline?</span><button className="danger" type="button" disabled={busy} onClick={unpublishStorefront}>Unpublish</button><button className="text-button" type="button" onClick={() => setConfirmUnpublish(false)}>Keep live</button></span>
            : <button className="text-button hide-sm" type="button" disabled={busy} onClick={() => setConfirmUnpublish(true)}>Unpublish</button>)}
          {published && <a className="icon-button" href={liveUrl} target="_blank" rel="noreferrer" aria-label="View live page" title="View live page"><Icon name="external" size={17} /></a>}
          <button className="ghost" type="button" disabled={busy || profileLoading || !dirty} onClick={() => persistStorefront(false)}>{busy ? 'Saving…' : 'Save draft'}</button>
          <button className="publish" type="button" disabled={busy || profileLoading} onClick={() => persistStorefront(true)}><Icon name="rocket" size={16} />{busy ? 'Publishing…' : published ? 'Publish updates' : 'Publish'}</button>
        </div> : null}
      </header>
      {signOutArmed && <p className="management-error studio-banner" role="alert">You have unsaved changes. Click sign out again to discard them, or save first.</p>}
      <ErrorBoundary key={section} inline>
      <Suspense fallback={<SectionLoading />}>
      {section === 'Home' ? <HomeView
        supabase={supabase}
        userId={session.user.id}
        activity={activity}
        profile={profile}
        blocks={blocks}
        design={design}
        socialLinks={socialLinks}
        appointments={appointments}
        loading={appointmentsLoading}
        error={appointmentsError}
        payout={payout}
        onNavigate={go}
        onAddContent={openPicker}
      /> : section === 'Appointments' ? <AppointmentsView
        appointments={appointments}
        loading={appointmentsLoading}
        error={appointmentsError}
        actionId={appointmentAction}
        onCancel={cancelAppointment}
        onNavigate={go}
        onAddBooking={openPicker}
      /> : section === 'Webinars' ? <WebinarsView supabase={supabase} userId={session.user.id} blocks={blocks} publishedBlocks={profile.published ? profile.published_blocks : []} onAddWebinar={openPicker} onEditBlock={(id) => { setSelected(id); go('Storefront', 'content'); }} />
      : section === 'Contacts' ? <ContactsView supabase={supabase} userId={session.user.id} />
      : section === 'Leads' ? <LeadsView supabase={supabase} userId={session.user.id} blocks={blocks} />
      : section === 'Landing pages' ? <LandingPagesView supabase={supabase} userId={session.user.id} handle={profile.published_handle || profile.handle} storefrontPublished={profile.published} />
      : section === 'Insights' ? <InsightsView supabase={supabase} userId={session.user.id} blocks={blocks} socialLinks={socialLinks} timeZone={profile.timezone} />
      : section === 'Questions' ? <QuestionsView supabase={supabase} userId={session.user.id} />
      : section === 'Members' ? <MembersView supabase={supabase} userId={session.user.id} blocks={blocks} />
      : section === 'Discount codes' ? <DiscountsView supabase={supabase} userId={session.user.id} blocks={blocks} />
      : section === 'Email' ? <BroadcastsView supabase={supabase} userId={session.user.id} />
      : section === 'Instagram AutoDM' ? <InstagramAutoDmView supabase={supabase} userId={session.user.id} />
      : section === 'Integrations' ? <IntegrationsView supabase={supabase} userId={session.user.id} onOpenAutoDm={FEATURES.instagramAutoDm ? () => go('Instagram AutoDM') : undefined} />
      : section === 'Media kit' ? <MediaKitView supabase={supabase} userId={session.user.id} handle={profile.published_handle || profile.handle} published={profile.published} blocks={blocks} accent={design.accent} avatarUrl={avatarUrl} />
      : section === 'Settings' ? <SettingsView
        supabase={supabase}
        userId={session.user.id}
        profile={profile}
        email={session.user.email || ''}
        busy={settingsBusy}
        error={settingsError}
        notice={settingsNotice}
        onSave={saveCreatorSettings}
        onUpdateEmail={updateAccountEmail}
        onUpdatePassword={updateAccountPassword}
        onProfileChange={setProfile}
        onAccountDeleted={async () => { await supabase.auth.signOut(); window.location.assign('/'); }}
        extraPanels={<Suspense fallback={<SectionLoading />}>
          <EmailSettingsPanel supabase={supabase} userId={session.user.id} />
          <TaxSettingsPanel supabase={supabase} userId={session.user.id} />
          <InvoicesPanel supabase={supabase} userId={session.user.id} />
          <PixelSettingsPanel supabase={supabase} userId={session.user.id} />
          <DomainSettingsPanel supabase={supabase} userId={session.user.id} published={profile.published} />
        </Suspense>}
      /> : section === 'Income' ? <IncomeView supabase={supabase} userId={session.user.id} email={session.user.email || ''} blocks={blocks} payout={payout} onPayoutChange={setPayout} />
      : <section className="workspace">
        <div className="editor-column">
          <div className="editor-tabbar">
          <div className="segmented segmented-fill editor-tabs" role="tablist" aria-label="Page editor" onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'content' : event.key === 'End' ? 'design' : editorTab === 'content' ? 'design' : 'content';
            setEditorTab(next);
            event.currentTarget.querySelector(`[data-tab="${next}"]`)?.focus();
          }}>{[['content', 'Content', 'layers'], ['design', 'Design', 'palette']].map(([id, label, icon]) => <button key={id} type="button" role="tab" id={`tab-${id}`} data-tab={id} aria-controls="editor-panel" aria-selected={editorTab === id} tabIndex={editorTab === id ? 0 : -1} className={editorTab === id ? 'active' : ''} onClick={() => setEditorTab(id)}><Icon name={icon} size={16} />{label}</button>)}</div>
          <HistoryTools history={history} canRevert={published && Array.isArray(profile.published_blocks)} onRevert={() => setConfirmRevert(true)} />
          </div>
          {confirmRevert && <p className="confirm-inline editor-revert-confirm" role="alert"><span>Replace your draft with your live page? Undo brings your edits back.</span><button className="danger" type="button" onClick={revertToLive}>Revert</button><button className="text-button" type="button" onClick={() => setConfirmRevert(false)}>Keep editing</button></p>}
          <div id="editor-panel" role="tabpanel" aria-labelledby={`tab-${editorTab}`}>

          {editorTab === 'content' ? <>
            <p className="visually-hidden" aria-live="polite">{orderMessage}</p>
            <div className="blocks">{blocks.map((block, index) => <Fragment key={block.id}><article
              data-editor-block={block.id}
              className={`block ${selected === block.id ? 'focused' : ''} ${!block.active ? 'inactive' : ''} ${dragOver === block.id ? 'drag-over' : ''} ${dragId === block.id ? 'dragging' : ''}`}
              draggable={block.type !== 'hero'}
              onDragStart={(event) => { setDragId(block.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', block.id); }}
              onDragOver={(event) => { if (dragId && dragId !== block.id && block.type !== 'hero') { event.preventDefault(); setDragOver(block.id); } }}
              onDragLeave={() => setDragOver((current) => (current === block.id ? null : current))}
              onDrop={(event) => { event.preventDefault(); if (dragId) moveBlockTo(dragId, block.id); setDragId(null); setDragOver(null); }}
              onDragEnd={() => { setDragId(null); setDragOver(null); }}
            >
              {block.type !== 'hero' ? <span className="drag-handle" aria-hidden="true" title="Drag to reorder"><Icon name="grip" size={16} /></span> : <span className="drag-handle is-placeholder" aria-hidden="true" />}
              <button className="block-main" type="button" aria-label={`Edit ${block.title || block.label}`} aria-expanded={selected === block.id} onClick={() => setSelected(selected === block.id ? '' : block.id)}>
                <span className={`block-art art-${block.type}`}>{block.type === 'hero' ? (avatarUrl ? <img src={avatarUrl} alt="" /> : initial) : <BlockIcon type={block.type} size={18} />}</span>
                <span className="block-copy"><span className="block-kind">{block.type === 'hero' ? 'Profile' : block.label}{block.access === 'paid' && <em className="badge badge-paid">Paid{block.price ? ` · ₹${block.price}` : ''}</em>}{!block.active && <em className="badge">Hidden</em>}{scheduleBadge(block)}</span><strong>{blockHeadline(block)}</strong>{block.copy && block.type !== 'text' && <small>{block.copy}</small>}</span>
                <Icon name="chevron-down" size={16} className="block-chevron" />
              </button>
              {block.type !== 'hero' && <span className="block-order">
                <button type="button" className="icon-button" aria-label={`Move ${block.title || block.label} up`} disabled={index === 0 || blocks[index - 1]?.type === 'hero'} onClick={() => moveBlock(block.id, -1)}><Icon name="chevron-up" size={15} /></button>
                <button type="button" className="icon-button" aria-label={`Move ${block.title || block.label} down`} disabled={index === blocks.length - 1} onClick={() => moveBlock(block.id, 1)}><Icon name="chevron-down" size={15} /></button>
              </span>}
              {block.type !== 'hero' && <button className={`switch ${block.active ? 'on' : ''}`} type="button" aria-label={`${block.active ? 'Hide' : 'Show'} ${block.title}`} aria-pressed={block.active} onClick={() => setBlocks((current) => current.map((item) => item.id === block.id ? { ...item, active: !item.active } : item))}><i /></button>}
            </article>
            {selected === block.id && <BlockEditor block={block} blocks={blocks} supabase={supabase} userId={session.user.id} payoutsActive={payoutsActive} onChange={(patch) => updateBlock(block.id, patch)} onDuplicate={() => duplicateBlock(block.id)} onGoToIncome={() => go('Income')} onClose={() => setSelected('')} onRemove={() => { setBlocks((current) => current.filter((item) => item.id !== block.id)); setSelected(''); }} />}
            </Fragment>)}</div>
            {!blocks.some((block) => block.type !== 'hero') && <div className="first-run">
              <p><b>Start your page</b><span>Add your first block. You can reorder and restyle everything later.</span></p>
              <div>{[['link', 'Link', 'link'], ['booking', 'Booking', 'calendar'], ['download', 'Free download', 'download'], ['heading', 'Heading', 'heading']].map(([type, label, icon]) => <button key={type} className="small-action" type="button" onClick={() => addBlock(type)}><Icon name={icon} size={15} />{label}</button>)}</div>
            </div>}
            <button className="add-block" type="button" onClick={() => setShowAdd(true)}><Icon name="plus" size={18} />Add content</button>
            <SocialEditor links={socialLinks} onAdd={addSocialLink} onChange={updateSocialLink} onRemove={(id) => setSocialLinks((current) => current.filter((link) => link.id !== id))} />
          </> : <DesignEditor design={design} supabase={supabase} userId={session.user.id} onChange={updateDesign} onPreset={setPreset} onTemplate={setTemplate} panel={designPanel} onPanelChange={setDesignPanel} content={previewContent} onPreview={setPreviewOverride} onEditProfile={editProfileBlock} assistant={FEATURES.aiDesign ? <Suspense fallback={null}><AiDesignAssistant supabase={supabase} design={design} onApply={updateDesign} /></Suspense> : null} />}
          </div>
        </div>
        <div className="preview-column" id="studio-preview">
          <div className="preview-toolbar"><span className="preview-label"><i className="live-dot" />{previewOverride ? 'Trying a template' : 'Live preview'}</span><PreviewDeviceSelector preview={preview} onChange={setPreview} label="Live preview device" showLabels={false} /></div>
          <div className={`preview-stage stage-${preview.toLowerCase()}`}><DeviceFrame device={preview} url={`fanatic.page${publicUrl}`}><StorefrontPreview blocks={blocks} socialLinks={socialLinks} design={previewDesign} preview={preview} variables={variables} handle={profile.handle} onSelectBlock={selectFromPreview} onSelectHeader={openHeaderEditor} selectedId={editorTab === 'content' ? selected : ''} onAddStarter={addBlock} /></DeviceFrame></div>
        </div>
      </section>}
      </Suspense>
      </ErrorBoundary>
    </main>
    {(error || notice) && <div className="toast-region">
      {error && <div className="toast is-error" role="alert"><Icon name="x" size={16} className="toast-icon" /><span>{error}</span><button type="button" aria-label="Dismiss" onClick={() => setError('')}><Icon name="x" size={14} /></button></div>}
      {notice && <div className="toast" role="status"><Icon name="check" size={16} className="toast-icon" /><span>{notice}</span>{published && <a href={liveUrl} target="_blank" rel="noreferrer">View page</a>}<button type="button" aria-label="Dismiss" onClick={() => setNotice('')}><Icon name="x" size={14} /></button></div>}
    </div>}
    {showAdd && <BlockPicker onClose={() => setShowAdd(false)} onAdd={addBlock} />}
    {commandOpen && <CommandMenu commands={commands} onClose={() => setCommandOpen(false)} />}
  </div>;
}

export function BlockEditor({ block, blocks = [], supabase, userId, payoutsActive, onChange, onRemove, onDuplicate, onGoToIncome, onClose }) {
  const isBooking = block.type === 'booking';
  const isAffiliate = block.type === 'affiliate';
  const isImage = block.type === 'image';
  const isDownload = block.type === 'download';
  const isWebinar = block.type === 'webinar';
  const nativeOffer = NATIVE_PAID_TYPES.includes(block.type);
  const isTestimonial = block.type === 'testimonial';
  const isStructure = isStructureBlock(block);
  const sellable = !isStructure && (SELLABLE_TYPES.includes(block.type) || block.access === 'paid');
  const [webinarTimeError, setWebinarTimeError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const zones = useMemo(() => listTimezones(), []);
  const availability = normalizeAvailability(block.availability);
  const webinarEnded = isWebinar && isWebinarEnded(block);

  useEffect(() => {
    setConfirmRemove(false);
    setWebinarTimeError('');
  }, [block.id]);

  const accessOptions = isBooking ? [['free', 'Free booking'], ['paid', 'Paid booking']]
    : isDownload ? [['free', 'Free download'], ['lead', 'Collect email before download'], ['paid', 'Paid download']]
      : isWebinar ? [['free', 'Free webinar'], ['paid', 'Paid webinar']]
        : block.type === 'question' ? [['paid', 'Paid question']] : null;

  // Keep the same wall-clock time when the creator switches the webinar's timezone.
  const changeWebinarZone = (timezone) => {
    setWebinarTimeError('');
    const local = formatDateTimeInput(block.startsAt, block.timezone);
    onChange({ timezone, startsAt: local ? dateTimeInputToISOString(local, timezone) || block.startsAt : block.startsAt });
  };

  return <section className="block-editor" aria-label={`Edit ${block.title || block.label}`}>
    {isStructure ? <StructureFields block={block} onChange={onChange} /> : <>
    <label>{block.type === 'hero' ? 'Your name' : isTestimonial ? 'Their name' : 'Title'}<input maxLength={80} value={block.title} onChange={(event) => onChange({ title: event.target.value })} /></label>
    <label>{block.type === 'hero' ? 'Short bio' : isTestimonial ? 'What they said' : 'Description'}{block.type === 'hero' || isTestimonial
      ? <textarea rows={isTestimonial ? 3 : 2} maxLength={300} value={block.copy} onChange={(event) => onChange({ copy: event.target.value })} />
      : <input maxLength={300} value={block.copy} onChange={(event) => onChange({ copy: event.target.value })} />}</label>
    {block.type === 'hero' && <ProfileProofEditor block={block} onChange={onChange} />}
    {block.type === 'hero' && <p className="field-help">Add your photo and cover in the Design tab.</p>}
    {isTestimonial && <TestimonialFields block={block} onChange={onChange} supabase={supabase} userId={userId} />}
    {block.type !== 'hero' && !isTestimonial && <label>Section heading (optional)<input maxLength={50} placeholder="Gallery, Shop, Services…" value={block.sectionTitle || ''} onChange={(event) => onChange({ sectionTitle: event.target.value })} /></label>}
    {nativeOffer && <section className="access-editor">
      <Segmented label="Access" value={block.access || 'free'} options={accessOptions.map(([value, label]) => [value, label.replace(/^(Free|Paid) (booking|download|webinar)$/, '$1').replace('Collect email before download', 'Email gated')])} onChange={(access) => onChange({ access })} />
      {block.access === 'paid' && <label>Price<div className="input-affix"><span>₹</span><input inputMode="decimal" placeholder="499" value={block.price || ''} onChange={(event) => onChange({ price: priceInput(event.target.value) })} /></div></label>}
      {block.access === 'paid' && !payoutsActive && <p className="management-error">Paid offers need active payouts before you can publish. <button className="text-button" type="button" onClick={onGoToIncome}>Set up payouts</button></p>}
      <p>{block.access === 'paid' ? 'Buyers pay by UPI, card, or netbanking through Razorpay. Fanatic’s fee is deducted and your share settles to your bank.' : isDownload ? 'Files are delivered through a private, short-lived link. Email signups appear in Contacts.' : isBooking ? 'Free bookings are confirmed immediately.' : 'Registrations appear in Webinars and Contacts.'}</p>
    </section>}
    {isBooking && <>
      <label>Location shown to visitors (optional)<input maxLength={200} placeholder="Google Meet, Zoom, or a studio address" value={block.location || ''} onChange={(event) => onChange({ location: event.target.value })} /></label>
      <label>Private meeting link (optional)<input type="url" placeholder="https://meet.google.com/…" value={block.meetingUrl || ''} onChange={(event) => onChange({ meetingUrl: event.target.value })} /><small className="field-help">Shown only after someone books, and in their calendar invite.</small></label>
      <AppointmentSettings availability={availability} zones={zones} onChange={(nextAvailability) => onChange({ availability: nextAvailability })} />
    </>}
    {isDownload && <DownloadFileInput
      value={block.filePath || ''}
      fileName={block.fileName || ''}
      fileSize={block.fileSize || 0}
      onChange={(patch) => onChange(patch)}
      supabase={supabase}
      userId={userId}
    />}
    {isWebinar && <section className="webinar-editor">
      <div className="editor-panel-heading"><div><h3>Session details</h3><span>The meeting link is private and shown after registration.</span></div></div>
      {webinarEnded && <p className="management-notice">This session has ended. Visitors see it as ended{block.replayUrl ? ', with your replay link' : ''}. Set a new start time to run it again.</p>}
      <TimezoneSelect value={block.timezone || ''} zones={zones} onChange={changeWebinarZone} />
      <label>Starts at<input type="datetime-local" value={formatDateTimeInput(block.startsAt, block.timezone)} onChange={(event) => {
        const startsAt = dateTimeInputToISOString(event.target.value, block.timezone);
        setWebinarTimeError(event.target.value && !startsAt ? 'This local time does not exist in the selected timezone.' : '');
        onChange({ startsAt });
      }} /></label>
      {webinarTimeError && <p className="management-error" role="alert">{webinarTimeError}</p>}
      <label>Registration capacity<input type="number" min="1" max="500" step="1" value={block.capacity ?? 50} onChange={(event) => onChange({ capacity: Number(event.target.value) })} /></label>
      <label>Private meeting URL<input type="url" placeholder="https://meet.google.com/..." value={block.meetingUrl || ''} onChange={(event) => onChange({ meetingUrl: event.target.value })} /></label>
      <label>Replay URL (optional)<input type="url" placeholder="https://youtu.be/..." value={block.replayUrl || ''} onChange={(event) => onChange({ replayUrl: event.target.value })} /><small className="field-help">Shown to everyone once the session has started.</small></label>
      <p>Registrants get the meeting link and a calendar file right away. Fanatic doesn’t send email reminders yet.</p>
    </section>}
    <CommerceBlockFields block={block} blocks={blocks} onChange={onChange} supabase={supabase} userId={userId} />
    {block.type === 'membership' && <MembershipBlockFields block={block} onChange={onChange} supabase={supabase} payoutsActive={payoutsActive} onGoToIncome={onGoToIncome} media={<ImageInput label="Thumbnail (optional)" value={block.imageUrl || ''} onChange={(imageUrl) => onChange({ imageUrl })} supabase={supabase} userId={userId} />} />}
    {!nativeOffer && block.type !== 'hero' && block.type !== 'membership' && !isTestimonial && <>
      {!isAffiliate && <section className="access-editor">
        <label>Access<select value={block.access || 'free'} onChange={(event) => onChange({ access: event.target.value })}><option value="free">Free to view</option><option value="paid">Paid via external checkout</option></select></label>
        <p>For this type, Fanatic links to your own checkout. Bookings, downloads, and webinars can be sold directly on Fanatic.</p>
      </section>}
      <ImageInput label={isImage ? 'Image' : 'Thumbnail (optional)'} value={block.imageUrl || ''} onChange={(imageUrl) => onChange({ imageUrl })} supabase={supabase} userId={userId} />
      {isImage && <label>Image description (alt text)<input maxLength={200} placeholder="Describe the image for people using screen readers" value={block.alt || ''} onChange={(event) => onChange({ alt: event.target.value })} /></label>}
      <label>{block.access === 'paid' ? 'External checkout or access URL' : isImage ? 'Destination URL (optional)' : block.type === 'video' ? 'YouTube or Vimeo URL' : block.type === 'podcast' ? 'Podcast or episode URL' : block.type === 'affiliate' ? 'Recommended product URL' : block.type === 'product' ? 'Product page URL' : 'Destination URL'}<input type="url" placeholder="https://" value={block.url || ''} onChange={(event) => onChange({ url: event.target.value })} /></label>
      {(block.type === 'product' || block.access === 'paid') && <label>{block.access === 'paid' ? 'Price (INR)' : 'Product price (INR, optional)'}<input inputMode="decimal" placeholder="499" value={block.price || ''} onChange={(event) => onChange({ price: event.target.value })} /></label>}
    </>}
    {isAffiliate && <label>Disclosure<input maxLength={160} value={block.disclosure || ''} onChange={(event) => onChange({ disclosure: event.target.value })} /></label>}
    {sellable && <SellingFields block={block} onChange={onChange} />}
    </>}
    {supportsLinkExtras(block) && <LinkExtrasFields block={block} onChange={onChange} />}
    <div className="block-editor-actions">
      {block.type !== 'hero' && <button className="small-action" type="button" onClick={onDuplicate}><Icon name="copy" size={15} />Duplicate</button>}
      {block.type !== 'hero' && (confirmRemove
        ? <span className="confirm-inline"><span>Remove “{block.title || block.label}” from your page?{isDownload && block.fileName ? ' The uploaded file stays in storage.' : ''}</span><button className="danger" type="button" onClick={onRemove}>Remove</button><button className="text-button" type="button" onClick={() => setConfirmRemove(false)}>Keep</button></span>
        : <button className="remove-content" type="button" onClick={() => setConfirmRemove(true)}><Icon name="trash" size={15} />Remove</button>)}
      {onClose && <button className="text-button done-button" type="button" onClick={onClose}>Done</button>}
    </div>
  </section>;
}

const priceInput = (value) => value.replace(/[^0-9.]/g, '').slice(0, 10);

// Conversion extras for offers: feature it, add a badge, show a discount, list what's included.
function SellingFields({ block, onChange }) {
  const priced = block.access === 'paid' || block.type === 'product';
  const pricing = offerPricing(block);
  const compare = String(block.compareAtPrice || '').trim();
  const compareInvalid = Boolean(compare && Number(block.price) > 0 && !(Number(compare) > Number(block.price)));
  return <section className="selling-editor">
    <div className="selling-head">
      <div><h4>Selling</h4><p>Make this offer stand out on your page.</p></div>
    </div>
    <div className="selling-feature">
      <span><b>Feature this offer</b><small>A bigger card with what’s included. On phones, a buy bar follows visitors down the page.</small></span>
      <button className={`switch ${block.featured ? 'on' : ''}`} type="button" aria-pressed={Boolean(block.featured)} aria-label="Feature this offer" onClick={() => onChange({ featured: !block.featured })}><i /></button>
    </div>
    <div className="selling-grid">
      <label>Badge (optional)<input list={`badges-${block.id}`} maxLength={BADGE_MAX} placeholder="Bestseller" value={block.badge || ''} onChange={(event) => onChange({ badge: event.target.value })} />
        <datalist id={`badges-${block.id}`}>{OFFER_BADGES.map((badge) => <option key={badge} value={badge} />)}</datalist>
      </label>
      {priced && <label>Original price (optional)<div className="input-affix"><span>₹</span><input inputMode="decimal" placeholder="999" aria-invalid={compareInvalid} value={block.compareAtPrice || ''} onChange={(event) => onChange({ compareAtPrice: priceInput(event.target.value) })} /></div>
        <small className={compareInvalid ? 'field-error' : 'field-help'}>{compareInvalid ? 'Must be higher than the price.' : pricing.saving > 0 ? `Shown struck through. Visitors see “Save ${pricing.saving}%”.` : 'Shown struck through next to the price.'}</small>
      </label>}
    </div>
    <label>Button text (optional)<input maxLength={28} placeholder={block.type === 'booking' ? 'Book my call' : block.type === 'webinar' ? 'Save my seat' : 'Get instant access'} value={block.ctaLabel || ''} onChange={(event) => onChange({ ctaLabel: event.target.value })} /></label>
    {block.featured && block.type !== 'membership' && <label>What’s included<textarea rows="4" maxLength={460} placeholder={'One per line, up to five\nLifetime access\nTemplates and worksheets'} value={block.points || ''} onChange={(event) => onChange({ points: event.target.value })} /><small className="field-help">Shown as a checklist on the featured card.</small></label>}
  </section>;
}

// Badge and up to three stats under the creator's name: social proof before the first offer.
function ProfileProofEditor({ block, onChange }) {
  const rows = [0, 1, 2].map((index) => block.highlights?.[index] || { value: '', label: '' });
  const setRow = (index, patch) => onChange({ highlights: rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row) });
  return <section className="proof-editor">
    <label>Credential badge (optional)<input maxLength={48} placeholder="Certified coach · 8 years" value={block.badge || ''} onChange={(event) => onChange({ badge: event.target.value })} /></label>
    <fieldset>
      <legend>Highlights (optional)</legend>
      <small className="field-help">Numbers that build trust, like 48k followers or 4.9★ rating.</small>
      {rows.map((row, index) => <div className="proof-row" key={index}>
        <input aria-label={`Highlight ${index + 1} number`} maxLength={14} placeholder={['48k', '1,200+', '4.9★'][index]} value={row.value} onChange={(event) => setRow(index, { value: event.target.value })} />
        <input aria-label={`Highlight ${index + 1} label`} maxLength={28} placeholder={['followers', 'students', 'rating'][index]} value={row.label} onChange={(event) => setRow(index, { label: event.target.value })} />
      </div>)}
    </fieldset>
  </section>;
}

function TestimonialFields({ block, onChange, supabase, userId }) {
  const rating = Number(block.rating ?? 5);
  return <>
    <label>Their role or result (optional)<input maxLength={60} placeholder="Landed a PM role · Student, cohort 4" value={block.role || ''} onChange={(event) => onChange({ role: event.target.value })} /></label>
    <ImageInput label="Their photo (optional)" value={block.imageUrl || ''} onChange={(imageUrl) => onChange({ imageUrl })} supabase={supabase} userId={userId} />
    <Segmented label="Rating" value={String(rating)} options={[['0', 'None'], ['3', '3★'], ['4', '4★'], ['5', '5★']]} onChange={(value) => onChange({ rating: Number(value) })} />
    <label>Section heading (optional)<input maxLength={50} placeholder="What people say" value={block.sectionTitle || ''} onChange={(event) => onChange({ sectionTitle: event.target.value })} /></label>
    <p className="field-help">Only share words people agreed to have published. Testimonials next to each other show as a swipeable row.</p>
  </>;
}

export function AppointmentSettings({ availability, zones, onChange }) {
  const [blockedDate, setBlockedDate] = useState('');
  const set = (patch) => onChange({ ...availability, ...patch });
  const updateDay = (dayNumber, patch) => set({ weekly: availability.weekly.map((day) => day.day === dayNumber ? { ...day, ...patch } : day) });
  const addBlockedDate = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(blockedDate)) return;
    set({ blockedDates: [...new Set([...availability.blockedDates, blockedDate])].sort() });
    setBlockedDate('');
  };

  return <section className="availability-editor">
    <div><h4>Availability</h4><p>Visitors see open times converted to their own timezone.</p></div>
    <TimezoneSelect value={availability.timezone} zones={zones} onChange={(timezone) => set({ timezone })} label="Your calendar timezone" />
    <div className="form-grid">
      <label>Call length<select value={availability.durationMinutes} onChange={(event) => set({ durationMinutes: Number(event.target.value) })}>{DURATION_OPTIONS.map((minutes) => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} minutes` : minutes === 90 ? '1.5 hours' : `${minutes / 60} hour${minutes > 60 ? 's' : ''}`}</option>)}</select></label>
      <label>Break between calls<select value={availability.bufferMinutes} onChange={(event) => set({ bufferMinutes: Number(event.target.value) })}>{BUFFER_OPTIONS.map((minutes) => <option key={minutes} value={minutes}>{minutes ? `${minutes} minutes` : 'None'}</option>)}</select></label>
      <label>Minimum notice<select value={availability.minNoticeMinutes} onChange={(event) => set({ minNoticeMinutes: Number(event.target.value) })}>{NOTICE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label>Bookable up to<select value={availability.windowDays} onChange={(event) => set({ windowDays: Number(event.target.value) })}>{WINDOW_OPTIONS.map((daysAhead) => <option key={daysAhead} value={daysAhead}>{daysAhead} days ahead</option>)}</select></label>
      <label>Max calls per day<input type="number" min="0" max="50" value={availability.maxPerDay} onChange={(event) => set({ maxPerDay: Math.max(0, Math.min(50, Number(event.target.value) || 0)) })} /><small className="field-help">0 means no limit.</small></label>
    </div>
    <div className="availability-days">{availability.weekly.map((day) => <div className="availability-day" key={day.day}>
      <label className="availability-day-toggle"><input type="checkbox" checked={day.enabled} onChange={(event) => updateDay(day.day, { enabled: event.target.checked })} /><span>{WEEKDAYS[day.day - 1].label}</span></label>
      <input aria-label={`${WEEKDAYS[day.day - 1].label} start time`} type="time" value={day.start} disabled={!day.enabled} onChange={(event) => updateDay(day.day, { start: event.target.value })} />
      <span>to</span>
      <input aria-label={`${WEEKDAYS[day.day - 1].label} end time`} type="time" value={day.end} disabled={!day.enabled} onChange={(event) => updateDay(day.day, { end: event.target.value })} />
    </div>)}</div>
    <div className="blocked-dates">
      <label>Days off<div className="inline-field"><input type="date" value={blockedDate} min={new Date().toISOString().slice(0, 10)} onChange={(event) => setBlockedDate(event.target.value)} /><button className="small-action" type="button" disabled={!blockedDate} onClick={addBlockedDate}>Add</button></div></label>
      {availability.blockedDates.length > 0 && <ul className="chip-list">{availability.blockedDates.map((date) => <li key={date}><span>{date}</span><button type="button" aria-label={`Remove ${date}`} onClick={() => set({ blockedDates: availability.blockedDates.filter((item) => item !== date) })}>×</button></li>)}</ul>}
    </div>
    <p className="availability-note">Paid bookings hold the time for 15 minutes while the visitor pays.</p>
  </section>;
}

export function SocialEditor({ links, onAdd, onChange, onRemove }) {
  return <section className="social-editor">
    <div className="editor-panel-heading"><div><h3>Social profiles</h3><span>Shown under your name.</span></div><button className="small-action" type="button" onClick={onAdd}><Icon name="plus" size={15} />Add</button></div>
    {links.length === 0 ? <p className="empty-social">No socials yet. Add Instagram, YouTube, WhatsApp, and more.</p> : links.map((link) => {
      const mismatch = Boolean(link.url && normalizeWebUrl(link.url) && !socialUrlMatchesPlatform(link.platform, link.url));
      return <div className="social-row" key={link.id}>
        <span className="social-row-icon" aria-hidden="true"><SocialIcon platform={link.platform} size={16} /></span>
        <label>Platform<select value={link.platform} onChange={(event) => onChange(link.id, { platform: event.target.value })}>{SOCIAL_PLATFORMS.map((platform) => <option key={platform}>{platform}</option>)}</select></label>
        <label>Profile URL<input type="url" placeholder={link.platform === 'WhatsApp' ? 'https://wa.me/919876543210' : 'https://'} value={link.url} aria-invalid={mismatch || undefined} onChange={(event) => onChange(link.id, { url: event.target.value })} />{mismatch && <small className="field-error">This link doesn’t point to {link.platform}. Check for typos.</small>}</label>
        <button className="icon-button" type="button" aria-label={`Remove ${link.platform}`} title="Remove" onClick={() => onRemove(link.id)}><Icon name="trash" size={15} /></button>
      </div>;
    })}
  </section>;
}

export function DownloadFileInput({ value, fileName, fileSize, onChange, supabase, userId }) {
  const fileInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const acceptedTypes = {
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'video/mp4': 'mp4',
  };
  const formattedSize = fileSize ? `${(fileSize / (1024 * 1024)).toFixed(1)} MB` : '';

  async function uploadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const extension = file.name.split('.').pop()?.toLowerCase() || '';
    const aliases = { 'application/x-zip-compressed': 'application/zip', 'application/x-zip': 'application/zip', 'audio/mp3': 'audio/mpeg', 'audio/x-m4a': 'audio/mp4' };
    const byExtension = { pdf: 'application/pdf', zip: 'application/zip', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4' };
    const contentType = aliases[file.type] || (acceptedTypes[file.type] ? file.type : !file.type ? byExtension[extension] : undefined);
    if (!contentType) {
      setError('Choose a PDF, ZIP, MP3, M4A, or MP4 file.');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('Files must be 50 MB or smaller.');
      return;
    }

    setUploading(true);
    setError('');
    const safeName = file.name.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(-120) || `download.${acceptedTypes[contentType]}`;
    const path = `${userId}/${crypto.randomUUID()}-${safeName}`;
    try {
      const { data, error: uploadError } = await supabase.storage.from('creator-downloads').upload(path, file, {
        cacheControl: '3600',
        contentType,
        upsert: false,
      });
      if (uploadError) {
        if (/bucket.*not found/i.test(uploadError.message)) {
          setError('Private download storage is not configured. Run the creator offerings migration in Supabase.');
        } else if (/row-level security|policy/i.test(uploadError.message)) {
          setError('Supabase blocked this upload. Apply the creator offerings migration and sign in again.');
        } else {
          setError(`Could not upload this file: ${uploadError.message}`);
        }
        return;
      }
      const safeOriginalName = file.name.replace(/[\r\n"]/g, '').slice(0, 180) || safeName;
      onChange({ filePath: data.path, fileName: safeOriginalName, fileSize: file.size });
    } catch (requestError) {
      setError(`Could not upload this file: ${requestError.message}`);
    } finally {
      setUploading(false);
    }
  }

  return <section className="download-file-editor">
    <div className="editor-panel-heading"><div><h3>Download file</h3><span>Private storage, up to 50 MB.</span></div></div>
    {fileName ? <div className="download-file-status"><span className="file-badge"><Icon name="file" size={18} /></span><div><b>{fileName}</b><span>{formattedSize || 'File uploaded'} · private</span></div><button className="icon-button" type="button" aria-label="Remove file" title="Remove file" onClick={() => onChange({ filePath: '', fileName: '', fileSize: 0 })}><Icon name="trash" size={15} /></button></div> : <button className="dropzone" type="button" disabled={uploading} onClick={() => fileInput.current?.click()}><Icon name="upload" size={20} /><b>{uploading ? 'Uploading…' : 'Upload the file visitors get'}</b><span>PDF, ZIP, MP3, M4A or MP4 · up to 50 MB</span></button>}
    <input ref={fileInput} className="image-file-input" type="file" accept=".pdf,.zip,.mp3,.m4a,.mp4,application/pdf,application/zip,audio/mpeg,audio/mp4,video/mp4" onChange={uploadFile} />
    {fileName && <button className="small-action" type="button" disabled={uploading} onClick={() => fileInput.current?.click()}><Icon name="upload" size={14} />{uploading ? 'Uploading…' : 'Replace file'}</button>}
    {error && <p className="image-input-error" role="alert">{error}</p>}
  </section>;
}

const NEW_PAGE_DESIGN = normalizeDesign({ ...DEFAULT_DESIGN, ...templateDesign(DESIGN_TEMPLATES.find((template) => template.id === 'launch')) });

const PICKER_GROUPS = [
  { title: 'Sell and book', copy: 'Free or paid. Paid ones check out with UPI through Razorpay.', types: ['booking', 'webinar', 'download', 'question', 'course', ...MEMBERSHIP_PICKER_TYPES] },
  { title: 'Share your work', copy: 'Links, media, and recommendations.', types: ['image', 'video', 'podcast', 'link', 'affiliate'] },
  { title: 'Build trust', copy: 'Reviews from clients and students sit right next to your offers.', types: ['testimonial'] },
  { title: 'Structure', copy: 'Headings, notes, and dividers to organise your page.', types: ['heading', 'text', 'divider'] },
];

export function BlockPicker({ onClose, onAdd }) {
  const ref = useDialog(onClose);
  return <div className="modal-backdrop" onClick={onClose}><section ref={ref} className="block-picker" role="dialog" aria-modal="true" aria-labelledby="block-picker-title" onClick={(event) => event.stopPropagation()}>
    <button className="icon-button modal-close" type="button" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
    <h2 id="block-picker-title">Add content</h2>
    {PICKER_GROUPS.map((group, groupIndex) => <section className="picker-group" key={group.title}>
      <div className="picker-group-heading"><h3>{group.title}</h3><p>{group.copy}</p></div>
      <div className="category-grid">{group.types.map((type, index) => {
        const item = BLOCK_CATALOG.find((entry) => entry.type === type);
        if (!item) return null;
        return <button className="category-option" type="button" data-autofocus={groupIndex === 0 && index === 0 ? '' : undefined} key={item.type} onClick={() => onAdd(item.type)}>
          <span className={`category-mark art-${item.type}`}><BlockIcon type={item.type} size={20} /></span>
          <span className="category-copy"><b>{item.label}{NATIVE_PAID_TYPES.includes(item.type) && <em className="badge badge-paid">Sell</em>}</b><small>{item.detail}</small></span>
          <Icon name="plus" size={16} className="category-add" />
        </button>;
      })}</div>
    </section>)}
  </section></div>;
}

export function AuthShowcase() {
  return <aside className="auth-showcase">
    <div className="auth-showcase-copy">
      <h2>One page for everything you sell.</h2>
      <p>Book calls, sell downloads, and run webinars from a page that looks like yours. Buyers pay by UPI, and payouts go to your bank.</p>
    </div>
    <ul className="auth-proof">
      <li><Icon name="check" size={14} />Razorpay payouts</li>
      <li><Icon name="check" size={14} />No coding</li>
      <li><Icon name="check" size={14} />Your contacts stay yours</li>
    </ul>
    <div className="auth-phone-wrap" aria-hidden="true"><div className="auth-phone"><DeviceFrame device="Mobile"><TemplateExample id="launch" /></DeviceFrame></div></div>
  </aside>;
}

export function AuthScreen({ onSubmit, onCheckHandle, busy, notice, error, initialMode = 'signup' }) {
  const [mode, setMode] = useState(initialMode);
  const [signupStep, setSignupStep] = useState(1);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [handleEdited, setHandleEdited] = useState(false);
  const [checkingHandle, setCheckingHandle] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [validationError, setValidationError] = useState('');
  const [signupSocials, setSignupSocials] = useState([{ id: crypto.randomUUID(), platform: 'Instagram', url: '' }]);

  const getSignupDetailsError = () => {
    if (!name.trim()) return 'Enter your name to create an account.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
    if (password.length < 8) return 'Use a password with at least 8 characters.';
    if (!HANDLE_PATTERN.test(slugify(handle))) {
      return 'Choose a page address with 3-30 letters, numbers, or hyphens.';
    }
    return '';
  };

  const finishSignup = (socials) => {
    setValidationError('');
    const detailsError = getSignupDetailsError();
    if (detailsError) {
      setSignupStep(1);
      setValidationError(detailsError);
      return;
    }
    if (socials.some((social) => social.url.trim() && !normalizeWebUrl(social.url))) {
      setValidationError('Enter a full profile URL starting with https://, or remove that profile.');
      return;
    }
    onSubmit('signup', {
      name,
      handle: slugify(handle),
      email: email.trim(),
      password,
      socialLinks: normalizeSocialLinks(socials),
    });
  };

  const addSignupSocial = () => setSignupSocials((current) => {
    const platform = SOCIAL_PLATFORMS.find((item) => !current.some((social) => social.platform === item));
    if (!platform) return current;
    return [...current, { id: crypto.randomUUID(), platform, url: '' }];
  });

  const submit = async (event) => {
    event.preventDefault();
    setValidationError('');
    if (mode === 'signup') {
      if (signupStep === 1) {
        const detailsError = getSignupDetailsError();
        if (detailsError) {
          setValidationError(detailsError);
          return;
        }
        const finalHandle = slugify(handle);
        setHandle(finalHandle);
        if (onCheckHandle) {
          setCheckingHandle(true);
          try {
            if (!(await onCheckHandle(finalHandle))) {
              setValidationError(`The page address “${finalHandle}” is already taken. Choose another one.`);
              return;
            }
          } catch {
            // Availability check is best-effort; the studio asks for a new address if creation fails.
          } finally {
            setCheckingHandle(false);
          }
        }
        setSignupStep(2);
        return;
      }
      finishSignup(signupSocials);
      return;
    }
    if (mode === 'reset') {
      onSubmit('reset', { email: email.trim() });
      return;
    }
    if (mode === 'recovery') {
      if (password.length < 8) return setValidationError('Use a password with at least 8 characters.');
      if (password !== confirmPassword) return setValidationError('The passwords do not match.');
      onSubmit('recovery', { password });
      return;
    }
    if (password.length < 8) return setValidationError('Use a password with at least 8 characters.');
    onSubmit(mode, { name, handle: slugify(handle), email: email.trim(), password });
  };

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setSignupStep(1);
    setValidationError('');
  };

  return <main className="auth-screen">
    <AuthShowcase />
    <section className="auth-card">
      <Logo className="auth-logo" />
      <div className="auth-card-heading">
        {mode === 'signup' && <span className="auth-step">Step {signupStep} of 2</span>}
        <h1>{mode === 'signup' ? signupStep === 1 ? 'Create your account' : 'Add your social profiles' : mode === 'recovery' ? 'Choose a new password' : mode === 'reset' ? 'Reset your password' : 'Sign in to Fanatic'}</h1>
        <p>{mode === 'signup' ? signupStep === 1 ? 'Pick your page address. You can change it later in Settings.' : 'These show on your page. You can skip this and add them later.' : mode === 'recovery' ? 'Set a new password to get back into your studio.' : mode === 'reset' ? 'Enter your account email and we’ll send you a reset link.' : 'Welcome back.'}</p>
      </div>
      <form onSubmit={submit}>
        {mode === 'signup' && signupStep === 1 && <>
          <label>Your name<input autoComplete="name" maxLength={80} required value={name} onChange={(event) => { setName(event.target.value); if (!handleEdited) setHandle(slugify(event.target.value)); }} /></label>
          <label>Your page address<div className="input-affix"><span>fanatic.page/s/</span><input autoComplete="off" required minLength={3} maxLength={30} value={handle} onChange={(event) => { setHandleEdited(true); setHandle(sanitizeSlugInput(event.target.value)); }} onBlur={() => setHandle((current) => slugify(current))} /></div></label>
        </>}
        {mode !== 'recovery' && (mode !== 'signup' || signupStep === 1) && <label>Email address<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>}
        {(mode === 'signin' || mode === 'recovery' || (mode === 'signup' && signupStep === 1)) && <label>{mode === 'recovery' ? 'New password' : 'Password'}<input type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>}
        {mode === 'recovery' && <label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>}
        {mode === 'signup' && signupStep === 2 && <div className="signup-socials">
          {signupSocials.map((social, index) => {
            const availablePlatforms = SOCIAL_PLATFORMS.filter((platform) => platform === social.platform || !signupSocials.some((other, otherIndex) => otherIndex !== index && other.platform === platform));
            return <div className="signup-social-row" key={social.id}>
              <span className="signup-social-mark" aria-hidden="true"><SocialIcon platform={social.platform} /></span>
              <label>Platform<select value={social.platform} onChange={(event) => setSignupSocials((current) => current.map((item) => item.id === social.id ? { ...item, platform: event.target.value } : item))}>{availablePlatforms.map((platform) => <option key={platform}>{platform}</option>)}</select></label>
              <label>Profile URL<input inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://..." value={social.url} onChange={(event) => setSignupSocials((current) => current.map((item) => item.id === social.id ? { ...item, url: event.target.value } : item))} /></label>
              <button className="icon-button signup-social-remove" type="button" aria-label={`Remove ${social.platform}`} onClick={() => setSignupSocials((current) => current.filter((item) => item.id !== social.id))}><Icon name="trash" size={15} /></button>
            </div>;
          })}
          <button className="signup-social-add" type="button" onClick={addSignupSocial} disabled={signupSocials.length >= SOCIAL_PLATFORMS.length}><Icon name="plus" size={15} />Add another profile</button>
          <p className="signup-social-note">These are public profile links, not account connections. Fanatic never signs in to your social accounts.</p>
        </div>}
        {(validationError || error) && <div className="auth-error" role="alert">{validationError || error}</div>}
        {notice && <div className="auth-notice" role="status">{notice}</div>}
        {mode === 'signup' && signupStep === 2 && <div className="signup-step-actions">
          <button className="signup-back" type="button" onClick={() => { setSignupStep(1); setValidationError(''); }}>Back</button>
          <button className="publish auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Create account'}</button>
        </div>}
        {!(mode === 'signup' && signupStep === 2) && <button className="publish auth-submit" type="submit" disabled={busy || checkingHandle}>{busy || checkingHandle ? 'Please wait…' : mode === 'signup' ? 'Continue' : mode === 'recovery' ? 'Update password' : mode === 'reset' ? 'Send reset link' : 'Sign in'}</button>}
      </form>
      {mode === 'signup' && signupStep === 2 && <button className="auth-switch signup-skip" type="button" disabled={busy} onClick={() => finishSignup([])}>Skip for now</button>}
      {mode === 'signin' && <button className="auth-switch" type="button" onClick={() => switchMode('reset')}>Forgot your password?</button>}
      {mode === 'reset' && <button className="auth-switch" type="button" onClick={() => switchMode('signin')}>Back to sign in</button>}
      {(mode === 'signup' || mode === 'signin') && <button className="auth-switch" type="button" onClick={() => switchMode(mode === 'signup' ? 'signin' : 'signup')}>{mode === 'signup' ? 'Already have an account? Sign in' : 'New to Fanatic? Create an account'}</button>}
    </section>
  </main>;
}

export function ClaimHandleScreen({ claim, email, onSubmit, onSignOut }) {
  const [handle, setHandle] = useState(claim.suggested || '');
  return <main className="brand-screen">
    <section className="brand-card claim-card">
      <Logo />
      <h1>Choose your page address</h1>
      <p>Your account {email ? `(${email}) ` : ''}is ready, but we couldn’t reserve your page address. Pick another to finish setting up your studio.</p>
      <form onSubmit={(event) => { event.preventDefault(); onSubmit(handle); }}>
        <label>Your page address<div className="input-affix"><span>fanatic.page/s/</span><input autoComplete="off" required minLength={3} maxLength={30} value={handle} onChange={(event) => setHandle(sanitizeSlugInput(event.target.value))} onBlur={() => setHandle((current) => slugify(current))} /></div></label>
        {claim.error && <div className="auth-error" role="alert">{claim.error}</div>}
        <button className="publish auth-submit" type="submit" disabled={claim.busy}>{claim.busy ? 'Please wait…' : 'Continue to my studio'}</button>
      </form>
      <button className="auth-switch" type="button" onClick={onSignOut}>Sign out</button>
    </section>
  </main>;
}

export function LeadsView({ supabase, userId, blocks }) {
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const blockTitles = new Map(blocks.map((block) => [block.id, block.title]));

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setLeads([]);
    Promise.all([
      supabase.from('creator_leads')
        .select('id,block_id,customer_name,customer_email,marketing_consent,created_at')
        .eq('creator_id', userId)
        .order('created_at', { ascending: false })
        .limit(1000),
      supabase.from('creator_webinar_registrations')
        .select('id,block_id,customer_name,customer_email,marketing_consent,created_at')
        .eq('creator_id', userId)
        .order('created_at', { ascending: false })
        .limit(1000),
    ]).then(([leadResult, webinarResult]) => {
        if (!active) return;
        if (leadResult.error) setError(loadErrorMessage('download leads', leadResult.error));
        else if (webinarResult.error) setError(loadErrorMessage('webinar leads', webinarResult.error));
        else {
          const downloadLeads = (leadResult.data || []).map((lead) => ({ ...lead, source_type: 'Download' }));
          const webinarLeads = (webinarResult.data || []).map((lead) => ({ ...lead, source_type: 'Webinar' }));
          setLeads([...downloadLeads, ...webinarLeads].sort((left, right) => new Date(right.created_at) - new Date(left.created_at)));
        }
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(loadErrorMessage('leads', requestError));
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  const enrichedLeads = leads.map((lead) => ({
    ...lead,
    source_title: `${lead.source_type}: ${blockTitles.get(lead.block_id) || 'Removed content'}`,
  }));
  const filteredLeads = enrichedLeads.filter((lead) => {
    const query = search.trim().toLowerCase();
    return !query || lead.customer_name.toLowerCase().includes(query) || lead.customer_email.toLowerCase().includes(query) || lead.source_title.toLowerCase().includes(query);
  });

  const exportLeads = () => downloadCsv('fanatic-leads.csv', formatLeadsCsv(filteredLeads));

  return <section className="customers-page leads-page">
    <div className="management-heading"><div><h2>Leads</h2><p>People who signed up for downloads and webinars.</p></div><button className="ghost" type="button" onClick={exportLeads} disabled={loading || filteredLeads.length === 0}>Export CSV</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <div className="customer-toolbar"><label>Search leads<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, or content" /></label><span>{loading ? 'Loading…' : `${filteredLeads.length} ${filteredLeads.length === 1 ? 'lead' : 'leads'}`}</span></div>
    {loading ? <div className="management-loading">Loading your leads…</div> : error ? <div className="management-empty"><p>Lead data is unavailable.</p><span>Try again after the connection is restored.</span></div> : leads.length === 0 ? <div className="management-empty"><p>Your leads will appear here.</p><span>People who sign up for a download or webinar will appear here.</span></div> : filteredLeads.length === 0 ? <div className="management-empty"><p>No matching leads.</p><span>Try another name, email, or content title.</span></div> : <div className="customer-list" role="list">
      {filteredLeads.map((lead) => <article className="customer-row lead-row" role="listitem" key={lead.id}>
        <div className="customer-identity"><span className="customer-avatar">{lead.customer_name.slice(0, 1).toUpperCase()}</span><div><b>{lead.customer_name}</b><a href={`mailto:${encodeURIComponent(lead.customer_email)}`}>{lead.customer_email}</a></div></div>
        <div className="customer-activity"><strong>{blockTitles.get(lead.block_id) || 'Removed content'}</strong><span>{lead.source_type} signup</span></div>
        <div className="customer-activity"><strong>{lead.marketing_consent ? 'Yes' : 'No'}</strong><span>Creator updates</span></div>
        <time dateTime={lead.created_at}>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(lead.created_at))}</time>
      </article>)}
    </div>}
    <p className="customer-privacy-note">Signups also appear in Contacts, where you can tag them or delete their data. Fanatic does not send marketing emails.</p>
  </section>;
}

export function LandingPagesView({ supabase, userId, handle, storefrontPublished }) {
  const [pages, setPages] = useState([]);
  const [editing, setEditing] = useState(null);
  const [preview, setPreview] = useState('Mobile');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingSnapshot, setEditingSnapshot] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const editingDirty = Boolean(editing) && JSON.stringify(editing) !== editingSnapshot;
  const beginEditing = (page) => {
    setEditing(page);
    setEditingSnapshot(JSON.stringify(page));
    setConfirmLeave(false);
  };
  const leaveEditor = () => {
    if (editingDirty && !confirmLeave) {
      setConfirmLeave(true);
      return;
    }
    setEditing(null);
    setConfirmLeave(false);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    supabase.from('creator_landing_pages')
      .select('*')
      .eq('creator_id', userId)
      .order('created_at', { ascending: false })
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(loadErrorMessage('landing pages', readError));
        else setPages(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(loadErrorMessage('landing pages', requestError));
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  function startNewPage() {
    setError('');
    setNotice('');
    beginEditing({
      id: null,
      slug: '',
      title: '',
      description: '',
      image_url: '',
      cta_text: 'Learn more',
      cta_url: '',
      design: normalizeDesign(DEFAULT_DESIGN),
      published: false,
    });
  }

  function updateDesign(patch) {
    setEditing((current) => {
      const design = normalizeDesign({ ...current.design, ...patch });
      for (const key of ['avatarUrl', 'heroImage', 'backgroundImage']) {
        if (Object.hasOwn(patch, key)) design[key] = patch[key];
      }
      return { ...current, design, image_url: design.heroImage };
    });
  }

  async function savePage(nextPublished = editing?.published ?? false) {
    if (!editing) return;
    if (nextPublished && !storefrontPublished) {
      setError('Publish your main storefront before publishing a standalone landing page.');
      setNotice('');
      return;
    }
    const slug = slugify(editing.slug || editing.title, 50);
    const title = editing.title.trim();
    const description = editing.description.trim();
    const ctaUrl = normalizeWebUrl(editing.cta_url);
    if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(slug)) {
      setError('Choose a page address with 3-50 letters, numbers, or hyphens.');
      setNotice('');
      return;
    }
    if (!title || title.length > 100 || description.length > 1000) {
      setError('Enter a title up to 100 characters and a description up to 1,000 characters.');
      setNotice('');
      return;
    }
    if (!editing.cta_text.trim() || editing.cta_text.length > 40 || !ctaUrl) {
      setError('Enter a call-to-action label and a valid destination starting with https://.');
      setNotice('');
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');
    const values = {
      creator_id: userId,
      slug,
      title,
      description,
      image_url: normalizeWebUrl(editing.design.heroImage) || '',
      cta_text: editing.cta_text.trim(),
      cta_url: ctaUrl,
      design: normalizeDesign(editing.design),
      published: nextPublished,
      // published_at is set by the server on first publish (and locks the slug).
    };

    try {
      const { data, error: saveError } = editing.id
        ? await supabase.from('creator_landing_pages').update(values).eq('id', editing.id).eq('creator_id', userId).select().single()
        : await supabase.from('creator_landing_pages').insert(values).select().single();
      if (saveError) {
        setError(saveError.code === '23505'
          ? 'You already have a landing page with that address.'
          : saveError.code === '23514' && editing.published_at
            ? 'This page was published, so its address is fixed and shared links keep working.'
            : `Could not save this landing page: ${saveError.message}`);
      } else {
        beginEditing({ ...data, design: normalizeDesign(data.design) });
        setPages((current) => [data, ...current.filter((page) => page.id !== data.id)]);
        setNotice(data.published ? 'Landing page published.' : 'Landing page saved.');
      }
    } catch (requestError) {
      setError(`Could not save this landing page: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function removePage(page) {
    setConfirmDeleteId('');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { error: deleteError } = await supabase.from('creator_landing_pages')
        .delete()
        .eq('id', page.id)
        .eq('creator_id', userId);
      if (deleteError) setError(`Could not delete this landing page: ${deleteError.message}`);
      else {
        setPages((current) => current.filter((item) => item.id !== page.id));
        if (editing?.id === page.id) setEditing(null);
        setNotice('Landing page deleted.');
      }
    } catch (requestError) {
      setError(`Could not delete this landing page: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  }

  return <section className="landing-pages-page">
    <div className="management-heading"><div><h2>Landing pages</h2><p>Focused pages for a single campaign, class, or resource.</p></div><button className="publish" type="button" onClick={startNewPage}><Icon name="plus" size={16} />New landing page</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {loading ? <div className="management-loading">Loading your landing pages…</div> : editing ? <>
      <div className="landing-page-editor">
        <div className="landing-page-form">
          <div className="editor-panel-heading"><div><h3>{editing.id ? 'Edit landing page' : 'New landing page'}</h3><span>{editingDirty ? 'Unsaved changes' : 'Build a focused page with its own address.'}</span></div>{confirmLeave
            ? <span className="confirm-inline"><span>Discard unsaved changes?</span><button className="danger" type="button" onClick={leaveEditor}>Discard</button><button className="text-button" type="button" onClick={() => setConfirmLeave(false)}>Keep editing</button></span>
            : <button className="small-action" type="button" onClick={leaveEditor}>Back to pages</button>}</div>
          <label>Page title<input maxLength={100} value={editing.title} onChange={(event) => setEditing((current) => ({ ...current, title: event.target.value, slug: current.published_at || current.id ? current.slug : slugify(event.target.value, 50) }))} /></label>
          <label>Page address<div className="input-affix"><span>/p/{handle}/</span><input maxLength={50} value={editing.slug} readOnly={Boolean(editing.published_at)} aria-describedby={editing.published_at ? 'slug-locked' : undefined} onChange={(event) => setEditing((current) => ({ ...current, slug: sanitizeSlugInput(event.target.value, 50) }))} onBlur={() => setEditing((current) => ({ ...current, slug: slugify(current.slug, 50) }))} /></div></label>
          {editing.published_at && <p className="settings-help" id="slug-locked">The address is fixed because this page has been published, so shared links keep working.</p>}
          <label>Description<textarea rows="4" maxLength={1000} value={editing.description} onChange={(event) => setEditing((current) => ({ ...current, description: event.target.value }))} /></label>
          <label>Call-to-action label<input maxLength={40} value={editing.cta_text} onChange={(event) => setEditing((current) => ({ ...current, cta_text: event.target.value }))} /></label>
          <label>Call-to-action destination<input type="url" placeholder="https://" value={editing.cta_url} onChange={(event) => setEditing((current) => ({ ...current, cta_url: event.target.value }))} /></label>
          <div className="settings-actions">
            <button className="ghost" type="button" disabled={busy} onClick={() => savePage(Boolean(editing.published && storefrontPublished))}>{busy ? 'Saving…' : editing.published && storefrontPublished ? 'Save changes' : 'Save draft'}</button>
            <button className="publish" type="button" disabled={busy || !storefrontPublished} onClick={() => savePage(true)}>{busy ? 'Saving…' : editing.published ? 'Publish updates' : 'Publish page'}</button>
            {editing.published && <button className="text-button" type="button" disabled={busy} onClick={() => savePage(false)}>Unpublish</button>}
          </div>
          {!storefrontPublished && <p className="landing-page-publish-note">Publish your main storefront before publishing landing pages.</p>}
          {editing.published && <a className="text-button" href={`/p/${handle}/${editing.slug}`} target="_blank" rel="noreferrer">Open landing page ↗</a>}
        </div>
        <div className="landing-page-preview">
          <div className="preview-toolbar"><span className="preview-label"><i className="live-dot" />Preview</span><PreviewDeviceSelector preview={preview} onChange={setPreview} label="Landing page preview device" showLabels={false} /></div>
          <div className={`preview-stage stage-${preview.toLowerCase()}`}><DeviceFrame device={preview} url={`fanatic.page/p/${handle}/${editing.slug || ''}`}><StorefrontPreview
            blocks={[
              { id: 'landing-preview-profile', type: 'hero', title: editing.title || 'Page title', copy: editing.description, active: true },
              { id: 'landing-preview-cta', type: 'link', label: 'Landing page link', title: editing.cta_text || 'Learn more', copy: '', url: editing.cta_url, active: Boolean(editing.cta_text) },
            ]}
            socialLinks={[]}
            design={normalizeDesign({ ...editing.design, heroImage: editing.design.heroImage || editing.image_url })}
            preview={preview}
            variables={designVariables(normalizeDesign(editing.design))}
            handle={handle}
          /></DeviceFrame></div>
        </div>
        <div className="landing-page-design"><DesignEditor design={editing.design} supabase={supabase} userId={userId} onChange={updateDesign} onPreset={(preset) => updateDesign(preset)} onTemplate={(template) => updateDesign(templateDesign(template))} /></div>
      </div>
    </> : pages.length === 0 ? <div className="management-empty"><p>No landing pages yet.</p><span>Create a page for a specific offer, webinar, or free resource.</span><button className="small-action" type="button" onClick={startNewPage}>Create landing page</button></div> : <div className="landing-page-list">{pages.map((page) => <article className="landing-page-row" key={page.id}>
      <span className="landing-page-icon" aria-hidden="true"><Icon name="file" /></span>
      <div><span className={`landing-page-status ${page.published ? 'is-published' : ''}`}>{page.published ? 'Published' : 'Draft'}</span><h3>{page.title}</h3><p>/p/{handle}/{page.slug}</p></div>
      <div className="landing-page-actions"><button className="small-action" type="button" onClick={() => { setError(''); setNotice(''); beginEditing({ ...page, design: normalizeDesign(page.design) }); }}>Edit</button>{page.published && <a className="small-action" href={`/p/${handle}/${page.slug}`} target="_blank" rel="noreferrer">View</a>}{page.published && <Suspense fallback={null}><QrButton url={`${window.location.origin}/p/${handle}/${page.slug}`} label={page.title} accent={normalizeDesign(page.design).accent} /></Suspense>}{confirmDeleteId === page.id
        ? <span className="confirm-inline"><span>Delete “{page.title}”? Its link stops working.</span><button className="danger" type="button" disabled={busy} onClick={() => removePage(page)}>Delete</button><button className="text-button" type="button" onClick={() => setConfirmDeleteId('')}>Keep</button></span>
        : <button className="remove-link" type="button" disabled={busy} onClick={() => setConfirmDeleteId(page.id)}>Delete</button>}</div>
    </article>)}</div>}
  </section>;
}

export function TemplateGalleryQA() {
  const [qaPreview, setQaPreview] = useState('Mobile');
  return <main className="template-gallery-qa">
    <header className="management-heading"><div><h2>Template gallery</h2><p>Every template with example content, for visual QA.</p></div><PreviewDeviceSelector preview={qaPreview} onChange={setQaPreview} label="Gallery preview device" /></header>
    <div className={`qa-grid qa-${qaPreview.toLowerCase()}`}>
      {DESIGN_TEMPLATES.map((template) => <figure key={template.id}><DeviceFrame device={qaPreview} url={`fanatic.page/s/${template.id}`}><TemplateExample id={template.id} preview={qaPreview} /></DeviceFrame><figcaption><b>{template.name}</b><small>{template.description}</small></figcaption></figure>)}
    </div>
  </main>;
}
