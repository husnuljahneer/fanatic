import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SiApplepodcasts,
  SiFacebook,
  SiInstagram,
  SiSpotify,
  SiSubstack,
  SiTiktok,
  SiTwitch,
  SiX,
  SiYoutube,
} from '@icons-pack/react-simple-icons';
import {
  BLOCK_CATALOG,
  DEFAULT_DESIGN,
  DESIGN_PRESETS,
  DESIGN_TEMPLATES,
  SOCIAL_PLATFORMS,
  designVariables,
  getVideoEmbedUrl,
  normalizeDesign,
  normalizeSocialLinks,
  normalizeWebUrl,
  sanitizePublishedBlocks,
  validateCreatorPage,
} from './storefront.js';
import { createDefaultAvailability, dateTimeInputToISOString, formatCalendarDate, formatDateTimeInput, getCalendarDateKeys, normalizeAvailability, WEEKDAYS } from './appointments.js';
import { formatCustomersCsv, formatLeadsCsv, formatWebinarRegistrationsCsv, summarizeStorefrontAnalytics } from './dashboard.js';
import { createSupabaseClient, supabaseConfigError } from './supabase.js';
import './styles.css';
import './system.css';
import './creator-pages.css';
import './fanatic-system.css';

const initialBlocks = [
  { id: 'profile', type: 'hero', label: 'Profile', title: 'My Studio', copy: 'Tell visitors what you make and why it matters.', active: true },
];

const authPreviewBlocks = [
  { id: 'auth-profile', type: 'hero', label: 'Profile', title: 'Maya Sen', copy: 'Stories, sounds, and small things made with care.', active: true },
  { id: 'auth-podcast', type: 'podcast', label: 'Podcast', title: 'A room of my own', copy: 'Conversations about making a creative life.', active: true },
  { id: 'auth-booking', type: 'booking', label: 'Calendar invite', title: 'Book a studio chat', copy: 'Choose a time to talk through your next idea.', active: true },
];

const TEMPLATE_EXAMPLES = {
  'after-hours': {
    name: 'Maya Vale', description: 'Producer and DJ', cover: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Spotify', 'YouTube'],
    blocks: [{ type: 'podcast', title: 'After hours radio', copy: 'Late-night selections and conversations.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Live at the studio', copy: 'A session from last weekend.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'paper-editorial': {
    name: 'Nina Park', description: 'Photographer and writer', cover: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Substack', 'Website'],
    blocks: [{ type: 'image', title: 'Selected stories', copy: 'Portraits and places, collected.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'product', title: 'Print editions', copy: 'A small selection from the archive.', sectionTitle: 'Print shop', imageUrl: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'gallery-noir': {
    name: 'Ari Sol', description: 'Visual artist', cover: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Selected work', copy: 'Recent paintings and installations.', sectionTitle: 'Gallery', imageUrl: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'image', title: 'Studio notes', copy: 'A record of work in progress.', sectionTitle: 'Gallery', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'studio-orange': {
    name: 'Lena Ortiz', description: 'Ceramic artist', cover: '',
    avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Website'],
    blocks: [{ type: 'product', title: 'The new collection', copy: 'Objects made for everyday rituals.', sectionTitle: 'Shop', imageUrl: 'https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Inside the studio', copy: 'A look at the making process.', sectionTitle: 'In the studio', imageUrl: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'soft-focus': {
    name: 'Sofia Reed', description: 'Movement coach', cover: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Website'],
    blocks: [{ type: 'course', title: 'Move with me', copy: 'Short practices for every day.', sectionTitle: 'Classes', imageUrl: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Private sessions', copy: 'Find a time for one-to-one coaching.', sectionTitle: 'Work together' }],
  },
  'field-notes': {
    name: 'June Albright', description: 'Garden designer', cover: 'https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Seasonal journal', copy: 'Notes from gardens through the year.', sectionTitle: 'Journal', imageUrl: 'https://images.unsplash.com/photo-1497250681960-ef046c08a56e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Garden visits', copy: 'Plan a consultation for your space.', sectionTitle: 'Consultations' }],
  },
  'blue-hour': {
    name: 'Asha Miles', description: 'Independent musician', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Spotify', 'YouTube', 'Instagram'],
    blocks: [{ type: 'podcast', title: 'Listen to the latest', copy: 'New music and live recordings.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'link', title: 'Upcoming shows', copy: 'Dates, tickets, and venue details.', sectionTitle: 'On stage' }],
  },
  'clean-mono': {
    name: 'Kai Nakamura', description: 'Independent designer', cover: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['LinkedIn', 'Website', 'Instagram'],
    blocks: [{ type: 'image', title: 'Selected projects', copy: 'A focused collection of recent work.', sectionTitle: 'Work', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Start a project', copy: 'Book a short introductory call.', sectionTitle: 'Contact' }],
  },
  afterglow: {
    name: 'Sol Reyes', description: 'Photographer and art director', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=1400&h=1000&q=80',
    avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'X', 'Website'],
    blocks: [{ type: 'image', title: 'Night studies', copy: 'A collection of portraits and live moments.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'booking', title: 'Book a shoot', copy: 'Tell me what you are making.', sectionTitle: 'Work together' }],
  },
  voltage: {
    name: 'Noah Kim', description: 'Designer, maker, and music fan', cover: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&w=1400&h=1000&q=80',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'Spotify', 'YouTube'],
    blocks: [{ type: 'link', title: 'Tools for creative teams', copy: 'A small set of things I have been building.', sectionTitle: 'On the internet' }, { type: 'video', title: 'Studio session', copy: 'A look at the latest work in progress.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=720&h=520&q=80' }],
  },
  'petal-press': {
    name: 'Alma Flores', description: 'Florist and image maker', cover: '',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'Substack', 'Website'],
    blocks: [{ type: 'image', title: 'Season in bloom', copy: 'Color and shape from the flower studio.', sectionTitle: 'Recent work', imageUrl: 'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'product', title: 'The weekly arrangement', copy: 'A fresh arrangement, made to order.', sectionTitle: 'The flower shop', imageUrl: 'https://images.unsplash.com/photo-1525310072745-f49212b5ac6d?auto=format&fit=crop&w=720&h=520&q=80' }],
  },
  'open-folio': {
    name: 'Alex Morgan', description: 'Independent designer and creative partner', cover: '',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['LinkedIn', 'Website', 'Instagram'],
    blocks: [{ type: 'image', title: 'Northstar identity', copy: 'Brand direction and a digital home.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'booking', title: 'Discuss a project', copy: 'A short conversation to see if we fit.', sectionTitle: 'Availability' }],
  },
  'portrait-stage': {
    name: 'Rebecca Taylor', description: 'Fitness coach', cover: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'X', 'Website'],
    blocks: [{ type: 'course', title: 'Train with me', copy: 'Strong, simple plans for real life.', sectionTitle: 'Training', imageUrl: 'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Latest workouts', copy: 'New sessions for home and gym.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Book a session', copy: 'Choose a time to train together.', sectionTitle: 'Work with me' }],
  },
  'atelier-objects': {
    name: 'Eloise Laurent', description: 'Ceramicist and maker', cover: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'product', title: 'The new collection', copy: 'Small-batch pieces from the studio.', sectionTitle: 'Objects', imageUrl: 'https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'image', title: 'Made by hand', copy: 'A closer look at the materials.', sectionTitle: 'At the atelier', imageUrl: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'listening-room': {
    name: 'Rory Ellis', description: 'Songwriter and producer', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Spotify', 'Apple Podcasts', 'Instagram'],
    blocks: [{ type: 'podcast', title: 'Listen to the record', copy: 'A new collection of songs.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Notes from the studio', copy: 'How the tracks came together.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'field-journal': {
    name: 'Samira Khan', description: 'Travel photographer', cover: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Travel stories', copy: 'Photographs and notes from the road.', sectionTitle: 'Stories', imageUrl: 'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'product', title: 'Print shop', copy: 'Selected images, printed to order.', sectionTitle: 'Prints', imageUrl: 'https://images.unsplash.com/photo-1497250681960-ef046c08a56e?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
};

const SOCIAL_ICONS = {
  Instagram: SiInstagram,
  TikTok: SiTiktok,
  YouTube: SiYoutube,
  Spotify: SiSpotify,
  'Apple Podcasts': SiApplepodcasts,
  Facebook: SiFacebook,
  X: SiX,
  Twitch: SiTwitch,
  Substack: SiSubstack,
};

const SOCIAL_MARKS = { LinkedIn: 'in', Website: '↗' };
const socialMark = (platform) => SOCIAL_MARKS[platform] || platform.slice(0, 2).toLowerCase();
const PREVIEW_DEVICES = [
  { value: 'Mobile', label: 'Phone' },
  { value: 'Tablet', label: 'Tablet' },
  { value: 'Desktop', label: 'Web' },
];

function SocialIcon({ platform }) {
  const Icon = SOCIAL_ICONS[platform];
  return Icon ? <Icon className="social-brand-icon" size={14} color="currentColor" aria-hidden="true" focusable="false" /> : <span aria-hidden="true">{socialMark(platform)}</span>;
}

function PreviewDeviceSelector({ preview, onChange, label }) {
  return <div className="preview-device-selector" role="group" aria-label={label}>
    {PREVIEW_DEVICES.map((device) => <button
      key={device.value}
      type="button"
      aria-pressed={preview === device.value}
      className={preview === device.value ? 'active' : ''}
      onClick={() => onChange(device.value)}
    >{device.label}</button>)}
  </div>;
}

const slugify = (value) => value.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
const typeDetails = (type) => BLOCK_CATALOG.find((item) => item.type === type);

function getPublicHandle() {
  const match = window.location.pathname.match(/^\/s\/([a-z0-9-]+)\/?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function getPublicLandingRoute() {
  const match = window.location.pathname.match(/^\/p\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/i);
  return match ? { handle: match[1].toLowerCase(), slug: match[2].toLowerCase() } : null;
}

function getAnalyticsSource() {
  const source = new URLSearchParams(window.location.search).get('utm_source');
  if (source?.trim()) return source.trim().slice(0, 120);
  if (!document.referrer) return '';
  try {
    return new URL(document.referrer).hostname.replace(/^www\./i, '').slice(0, 120);
  } catch {
    return '';
  }
}

export function App() {
  const supabase = useMemo(() => createSupabaseClient(), []);
  const [qaPreview, setQaPreview] = useState('Desktop');
  const publicHandle = getPublicHandle();
  const publicLandingRoute = getPublicLandingRoute();

  if (import.meta.env.DEV && window.location.search.includes('template-gallery-qa')) {
    return <main className="template-gallery-qa" style={{ maxWidth: 1480, margin: '0 auto', padding: '24px' }}>
      <header className="editor-panel-heading template-heading"><div><h1>Responsive template previews</h1><span>Visual check for new styles.</span></div><PreviewDeviceSelector preview={qaPreview} onChange={setQaPreview} label="Gallery preview device" /></header>
      <div className="template-list" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        {DESIGN_TEMPLATES.map((template) => <TemplatePreviewCard key={template.id} template={template} selected={false} onSelect={() => {}} preview={qaPreview} />)}
      </div>
    </main>;
  }

  if (publicHandle) return <PublicStorefront supabase={supabase} handle={publicHandle} />;
  if (publicLandingRoute) return <PublicLandingPage supabase={supabase} {...publicLandingRoute} />;
  return <CreatorStudio supabase={supabase} />;
}

function CreatorStudio({ supabase }) {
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
  const [section, setSection] = useState('Home');
  const [blocks, setBlocks] = useState(initialBlocks);
  const [socialLinks, setSocialLinks] = useState([]);
  const [design, setDesign] = useState(DEFAULT_DESIGN);
  const [selected, setSelected] = useState('profile');
  const [editorTab, setEditorTab] = useState('content');
  const [showAdd, setShowAdd] = useState(false);
  const [preview, setPreview] = useState('Desktop');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [appointments, setAppointments] = useState([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [appointmentsError, setAppointmentsError] = useState('');
  const [appointmentAction, setAppointmentAction] = useState('');
  const [settingsError, setSettingsError] = useState('');
  const [settingsNotice, setSettingsNotice] = useState('');
  const [settingsBusy, setSettingsBusy] = useState(false);
  const selectedBlock = useMemo(() => blocks.find((block) => block.id === selected), [blocks, selected]);
  const profileBlock = blocks.find((block) => block.type === 'hero');
  const published = Boolean(profile?.published);

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return undefined;
    }

    supabase.auth.getSession()
      .then(({ data, error: sessionError }) => {
        if (sessionError) setAuthError(sessionError.message);
        setSession(data?.session ?? null);
        setProfileLoading(Boolean(data?.session?.user));
        setAuthLoading(false);
      })
      .catch((sessionError) => {
        setAuthError(`Could not restore your sign-in: ${sessionError.message}`);
        setAuthLoading(false);
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      setProfileLoading(Boolean(nextSession?.user));
      setAuthError('');
      setAuthNotice('');
      if (event === 'PASSWORD_RECOVERY') setRecoveryPending(true);
      setProfile(null);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    if (!session?.user || !supabase) return;
    let active = true;
    setProfileLoading(true);
    setError('');

    async function loadProfile() {
      try {
        const { data, error: readError } = await supabase
          .from('creator_storefronts')
          .select('*')
          .eq('id', session.user.id)
          .maybeSingle();

        if (!active) return;
        if (readError) {
          setError(`Could not load your storefront: ${readError.message}`);
          setProfileLoading(false);
          return;
        }

        if (data) {
          setProfile(data);
          setBlocks(Array.isArray(data.blocks) ? data.blocks.map((block) => block.type === 'booking'
            ? { ...block, availability: normalizeAvailability(block.availability) }
            : block) : initialBlocks);
          setSocialLinks(Array.isArray(data.social_links) ? data.social_links : []);
          setDesign(normalizeDesign(data.design));
          setProfileLoading(false);
          return;
        }

        const metadata = session.user.user_metadata ?? {};
        const displayName = metadata.display_name || session.user.email?.split('@')[0] || 'My Studio';
        const handle = metadata.handle || slugify(displayName) || `creator-${session.user.id.slice(0, 8)}`;
        const { data: created, error: createError } = await supabase
          .from('creator_storefronts')
          .insert({
            id: session.user.id,
            handle,
            display_name: displayName,
            bio: 'Tell visitors what you make and why it matters.',
            blocks: initialBlocks.map((block) => ({ ...block, title: displayName })),
            social_links: normalizeSocialLinks(metadata.social_links),
            design: DEFAULT_DESIGN,
          })
          .select()
          .single();

        if (!active) return;
        if (createError) {
          setError(`Could not create your storefront: ${createError.message}`);
        } else {
          setProfile(created);
          setBlocks(created.blocks);
          setSocialLinks(normalizeSocialLinks(created.social_links));
          setDesign(normalizeDesign(created.design));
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
  }, [session, supabase]);

  useEffect(() => {
    if (!['Home', 'Appointments'].includes(section) || !session?.user || !supabase) return undefined;
    let active = true;
    setAppointmentsLoading(true);
    setAppointmentsError('');
    supabase.from('appointments')
      .select('id,block_id,title,customer_name,customer_email,customer_note,starts_at,ends_at,timezone,status,created_at')
      .eq('creator_id', session.user.id)
    .order('created_at', { ascending: false })
    .limit(200)
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setAppointmentsError(`Could not load appointments: ${readError.message}`);
        else setAppointments(data || []);
        setAppointmentsLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setAppointmentsError(`Could not load appointments: ${requestError.message}`);
        setAppointmentsLoading(false);
      });
    return () => { active = false; };
  }, [section, session?.user?.id, supabase]);

  const updateBlock = (id, patch) => setBlocks((current) => current.map((block) => block.id === id ? { ...block, ...patch } : block));
  const updateDesign = (patch) => setDesign((current) => {
    const updated = normalizeDesign({ ...current, ...patch });
    for (const key of ['avatarUrl', 'heroImage']) {
      if (Object.hasOwn(patch, key)) updated[key] = patch[key];
    }
    return updated;
  });
  const updateSocialLink = (id, patch) => setSocialLinks((current) => current.map((link) => link.id === id ? { ...link, ...patch } : link));

  const addBlock = (type) => {
    const item = typeDetails(type);
    if (!item) return;
    const id = crypto.randomUUID();
    const next = {
      id,
      type,
      label: item.label,
      title: item.title,
      copy: item.copy,
      url: '',
      imageUrl: '',
      price: '',
      access: 'free',
      ...(type === 'booking' ? { availability: createDefaultAvailability('Asia/Kolkata') } : {}),
      ...(type === 'download' ? { filePath: '', fileName: '', fileSize: 0 } : {}),
      ...(type === 'webinar' ? {
        startsAt: '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        capacity: 50,
        meetingUrl: '',
      } : {}),
      disclosure: type === 'affiliate' ? 'Affiliate link. I may earn a commission.' : '',
      active: true,
    };
    setBlocks((current) => [...current, next]);
    setSelected(id);
    setEditorTab('content');
    setShowAdd(false);
  };

  const addSocialLink = () => {
    const id = crypto.randomUUID();
    setSocialLinks((current) => [...current, { id, platform: 'Instagram', url: '' }]);
  };

  const setPreset = (preset) => setDesign((current) => normalizeDesign({
    ...current,
    background: preset.background,
    text: preset.text,
    surface: preset.surface,
    accent: preset.accent,
  }));

  const setTemplate = (template) => setDesign((current) => normalizeDesign({
    ...current,
    ...template,
    template: template.id,
    heroOverlay: template.heroOverlay ?? 58,
    avatarUrl: current.avatarUrl,
    heroImage: current.heroImage,
  }));

  const persistStorefront = async (publishChanges) => {
    if (!profile || !supabase) return;
    const validationMessage = validateCreatorPage(blocks, socialLinks);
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

    setBusy(true);
    setNotice('');
    setError('');
    const safeDesign = normalizeDesign(design);
    const displayName = profileBlock?.title?.trim() || 'My Studio';
    const bio = profileBlock?.copy?.trim() || '';
    const updates = {
      handle: profile.handle,
      display_name: displayName,
      bio,
      theme: safeDesign.background.toLowerCase() === '#26332d' ? 'ink' : 'paper',
      blocks,
      social_links: socialLinks,
      design: safeDesign,
      ...(publishChanges ? {
        published: true,
        published_handle: profile.handle,
        published_display_name: displayName,
        published_bio: bio,
        published_theme: safeDesign.background.toLowerCase() === '#26332d' ? 'ink' : 'paper',
        published_blocks: sanitizePublishedBlocks(blocks),
        published_social_links: socialLinks,
        published_design: safeDesign,
        published_at: new Date().toISOString(),
      } : {}),
    };

    try {
      const webinarDetails = blocks
        .filter((block) => block.type === 'webinar' && block.active && block.meetingUrl)
        .map((block) => ({
          creator_id: session.user.id,
          block_id: block.id,
          meeting_url: block.meetingUrl,
          updated_at: new Date().toISOString(),
        }));
      if (webinarDetails.length > 0) {
        const { error: webinarError } = await supabase
          .from('creator_webinar_details')
          .upsert(webinarDetails, { onConflict: 'creator_id,block_id' });
        if (webinarError) throw new Error(`Could not save your private webinar links: ${webinarError.message}`);
      }

      const { data, error: saveError } = await supabase
        .from('creator_storefronts')
        .update(updates)
        .eq('id', session.user.id)
        .select()
        .single();

      if (saveError) {
        setError(`Could not ${publishChanges ? 'publish' : 'save'} your page: ${saveError.message}`);
      } else {
        setProfile(data);
        setNotice(publishChanges ? 'Your page is live.' : 'Draft saved.');
      }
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

  async function handleSignOut() {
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
    if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(handle)) {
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
    const nextBlocks = blocks.map((block) => block.type === 'hero'
      ? { ...block, title: displayName, copy: bio }
      : block);
    const updates = {
      handle,
      display_name: displayName,
      bio,
      blocks: nextBlocks,
      ...(profile.published ? {
        published_handle: handle,
        published_display_name: displayName,
        published_bio: bio,
          published_blocks: sanitizePublishedBlocks(nextBlocks),
      } : {}),
    };

    try {
      const { data, error: updateError } = await supabase
        .from('creator_storefronts')
        .update(updates)
        .eq('id', session.user.id)
        .select()
        .single();

      if (updateError) {
        setSettingsError(updateError.code === '23505'
          ? 'That page address is already in use. Choose another one.'
          : `Could not update your page details: ${updateError.message}`);
      } else {
        setProfile(data);
        setBlocks(nextBlocks);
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
  if (authLoading) return <div className="screen-loading">Loading your studio…</div>;
  if (recoveryPending) return <AuthScreen initialMode="recovery" onSubmit={handleAuth} busy={authBusy} notice={authNotice} error={authError} />;
  if (!session) return <AuthScreen onSubmit={handleAuth} busy={authBusy} notice={authNotice} error={authError} />;
  if (profileLoading) return <div className="screen-loading">Setting up your studio…</div>;
  if (!profile) return <div className="public-message"><h1>Your studio couldn’t load.</h1><p>{error || 'No storefront profile is available for this account.'}</p><button className="publish" onClick={() => window.location.reload()}>Reload studio</button></div>;

  const publicUrl = `/s/${profile.handle}`;
  const variables = designVariables(design);

  return <div className="app-shell">
    <aside className="rail">
      <div className="wordmark">fanatic<span>°</span></div>
      <div className="workspace-switch"><span className="portrait">{(profile.display_name || 'F').slice(0, 1).toUpperCase()}</span><span>{profile.display_name || 'Your studio'}</span><b>⌄</b></div>
      <nav aria-label="Creator studio">
        {['Home', 'Storefront', 'Appointments', 'Webinars', 'Income', 'Customers', 'Leads', 'Landing pages', 'Insights'].map((item) => <button
          key={item}
          className={section === item ? 'nav-item selected' : 'nav-item'}
          aria-pressed={section === item}
          onClick={() => setSection(item)}
        >{item}</button>)}
      </nav>
      <div className="rail-bottom"><button className="nav-item" aria-pressed={section === 'Settings'} onClick={() => setSection('Settings')}>Settings</button><div className="creator-mini"><span className="portrait small">{(profile.display_name || 'F').slice(0, 1).toUpperCase()}</span><span><b>{profile.display_name || 'Creator'}</b><em>{session.user.email}</em></span><button className="sign-out" onClick={handleSignOut}>Sign out</button></div></div>
    </aside>
    <main className="studio">
      <header className="topbar"><div><span className="eyebrow">{section}</span><h1>{section === 'Storefront' ? 'Your storefront' : section}</h1></div>{section === 'Storefront' && <div className="top-actions"><button className="ghost" disabled={busy || profileLoading} onClick={() => persistStorefront(false)}>{busy ? 'Saving…' : 'Save draft'}</button><button className="publish" disabled={busy || profileLoading} onClick={() => persistStorefront(true)}>{busy ? 'Publishing…' : published ? 'Publish updates' : 'Publish page'}</button></div>}</header>
      {section === 'Home' ? <HomeView
        profile={profile}
        blocks={blocks}
        appointments={appointments}
        loading={appointmentsLoading}
        error={appointmentsError}
        onNavigate={setSection}
      /> : section === 'Appointments' ? <AppointmentsView
        appointments={appointments}
        loading={appointmentsLoading}
        error={appointmentsError}
        actionId={appointmentAction}
        onCancel={cancelAppointment}
        onAddBooking={() => { setSection('Storefront'); setEditorTab('content'); setShowAdd(true); }}
      /> : section === 'Webinars' ? <WebinarsView supabase={supabase} userId={session.user.id} blocks={blocks} onAddWebinar={() => { setSection('Storefront'); setEditorTab('content'); setShowAdd(true); }} /> : section === 'Customers' ? <CustomersView supabase={supabase} userId={session.user.id} /> : section === 'Leads' ? <LeadsView supabase={supabase} userId={session.user.id} blocks={blocks} /> : section === 'Landing pages' ? <LandingPagesView supabase={supabase} userId={session.user.id} handle={profile.published_handle || profile.handle} storefrontPublished={profile.published} /> : section === 'Insights' ? <InsightsView
        supabase={supabase}
        userId={session.user.id}
        blocks={blocks}
        socialLinks={socialLinks}
      /> : section === 'Settings' ? <SettingsView
        profile={profile}
        email={session.user.email || ''}
        busy={settingsBusy}
        error={settingsError}
        notice={settingsNotice}
        onSave={saveCreatorSettings}
        onUpdateEmail={updateAccountEmail}
        onUpdatePassword={updateAccountPassword}
      /> : section === 'Income' ? <IncomeView blocks={blocks} /> : <section className="workspace">
        <div className="editor-column">
          <div className="editor-heading"><div><h2>Build your page</h2><p>Add your work, links, and ways to connect.</p></div></div>
          <div className="tabs" role="tablist" aria-label="Page editor"><button role="tab" aria-selected={editorTab === 'content'} className={`tab ${editorTab === 'content' ? 'active' : ''}`} onClick={() => setEditorTab('content')}>Content</button><button role="tab" aria-selected={editorTab === 'design'} className={`tab ${editorTab === 'design' ? 'active' : ''}`} onClick={() => setEditorTab('design')}>Design</button></div>

          {editorTab === 'content' ? <>
            <div className="blocks">{blocks.map((block, index) => <article key={block.id} className={`block ${selected === block.id ? 'focused' : ''} ${!block.active ? 'inactive' : ''}`}>
              <button className="block-main" type="button" aria-label={`Edit ${block.title || block.label}`} aria-pressed={selected === block.id} onClick={() => setSelected(block.id)}>
                <span className="block-index">{String(index + 1).padStart(2, '0')}</span>
                <span className={`block-art ${block.type}`}>{block.type === 'hero' ? 'ME' : typeDetails(block.type)?.label.slice(0, 2).toUpperCase()}</span>
                <span className="block-copy"><span>{block.label}</span><strong>{block.title}</strong><small>{block.copy}</small></span>
              </button>
              {block.type !== 'hero' && <button className="toggle" type="button" aria-label={`${block.active ? 'Hide' : 'Show'} ${block.title}`} aria-pressed={block.active} onClick={() => setBlocks((current) => current.map((item) => item.id === block.id ? { ...item, active: !item.active } : item))}><i className={block.active ? 'on' : ''}></i></button>}
            </article>)}</div>
            <button className="add-block" onClick={() => setShowAdd(true)}>+ Add content</button>
            {selectedBlock && <BlockEditor block={selectedBlock} supabase={supabase} userId={session.user.id} onChange={(patch) => updateBlock(selectedBlock.id, patch)} onRemove={() => { setBlocks((current) => current.filter((item) => item.id !== selectedBlock.id)); setSelected('profile'); }} />}
            <SocialEditor links={socialLinks} onAdd={addSocialLink} onChange={updateSocialLink} onRemove={(id) => setSocialLinks((current) => current.filter((link) => link.id !== id))} />
          </> : <DesignEditor design={design} supabase={supabase} userId={session.user.id} preview={preview} onPreviewChange={setPreview} onChange={updateDesign} onPreset={setPreset} onTemplate={setTemplate} />}

          {error && <div className="inline-error" role="alert">{error}</div>}
          {notice && <div className="inline-notice" role="status">{notice}{published && <a href={publicUrl} target="_blank" rel="noreferrer">View page ↗</a>}</div>}
        </div>
        <div className="preview-column"><div className="preview-label"><div><span>LIVE PREVIEW</span><b>fanatic.page{publicUrl}</b></div><PreviewDeviceSelector preview={preview} onChange={setPreview} label="Live preview device" /></div><StorefrontPreview blocks={blocks} socialLinks={socialLinks} design={design} preview={preview} variables={variables} /></div>
      </section>}
    </main>
    {showAdd && <BlockPicker onClose={() => setShowAdd(false)} onAdd={addBlock} />}
  </div>;
}

function BlockEditor({ block, supabase, userId, onChange, onRemove }) {
  const isBooking = block.type === 'booking';
  const isAffiliate = block.type === 'affiliate';
  const isImage = block.type === 'image';
  const isDownload = block.type === 'download';
  const isWebinar = block.type === 'webinar';
  const [webinarTimeError, setWebinarTimeError] = useState('');
  const availability = normalizeAvailability(block.availability);

  return <section className="block-editor"><div className="editor-panel-heading"><h3>Edit {block.label.toLowerCase()}</h3><span>{block.type === 'hero' ? 'Your introduction' : 'Shown on your public page'}</span></div>
    <label>Title<input maxLength={80} value={block.title} onChange={(event) => onChange({ title: event.target.value })} /></label>
    <label>Description<input maxLength={300} value={block.copy} onChange={(event) => onChange({ copy: event.target.value })} /></label>
    {block.type !== 'hero' && <label>Section heading (optional)<input maxLength={50} placeholder="Gallery, Shop, Services…" value={block.sectionTitle || ''} onChange={(event) => onChange({ sectionTitle: event.target.value })} /></label>}
    {isBooking && <AppointmentSettings availability={availability} onChange={(nextAvailability) => onChange({ availability: nextAvailability })} />}
    {isDownload && <>
      <DownloadFileInput
        value={block.filePath || ''}
        fileName={block.fileName || ''}
        fileSize={block.fileSize || 0}
        onChange={(patch) => onChange(patch)}
        supabase={supabase}
        userId={userId}
      />
      <section className="access-editor">
        <label>Access<select value={block.access || 'free'} onChange={(event) => onChange({ access: event.target.value })}><option value="free">Free download</option><option value="lead">Collect email before download</option></select></label>
        <p>Files are delivered through a private, short-lived download link. Email signups are saved to Leads.</p>
      </section>
    </>}
    {isWebinar && <section className="webinar-editor">
      <div className="editor-panel-heading"><div><h3>Session details</h3><span>The meeting link is private and shown after registration.</span></div></div>
      <label>Starts at<input type="datetime-local" value={formatDateTimeInput(block.startsAt, block.timezone)} onChange={(event) => {
        const startsAt = dateTimeInputToISOString(event.target.value, block.timezone);
        setWebinarTimeError(event.target.value && !startsAt ? 'This local time does not exist in the selected timezone.' : '');
        onChange({ startsAt });
      }} /></label>
      {webinarTimeError && <p className="management-error" role="alert">{webinarTimeError}</p>}
      <label>Timezone<input value={block.timezone || ''} placeholder="Asia/Kolkata" onChange={(event) => { setWebinarTimeError(''); onChange({ timezone: event.target.value }); }} /></label>
      <label>Registration capacity<input type="number" min="1" max="500" step="1" value={block.capacity ?? 50} onChange={(event) => onChange({ capacity: Number(event.target.value) })} /></label>
      <label>Private meeting URL<input type="url" placeholder="https://meet.google.com/..." value={block.meetingUrl || ''} onChange={(event) => onChange({ meetingUrl: event.target.value })} /></label>
      <p>Fanatic collects registrations and shows this link after signup. It does not send calendar invitations or email reminders.</p>
    </section>}
    {!isBooking && block.type !== 'hero' && <>
      {!isAffiliate && !isDownload && !isWebinar && <section className="access-editor">
        <label>Access<select value={block.access || 'free'} onChange={(event) => onChange({ access: event.target.value })}><option value="free">Free to view</option><option value="paid">Paid via external checkout</option></select></label>
        <p>Fanatic does not take or verify payments. Paid offers link to your external checkout or access page.</p>
      </section>}
      {!isDownload && (isImage || block.type !== 'affiliate') && <ImageInput label={isImage ? 'Image' : 'Cover image (optional)'} value={block.imageUrl || ''} onChange={(imageUrl) => onChange({ imageUrl })} supabase={supabase} userId={userId} />}
      {!isDownload && !isWebinar && <label>{block.access === 'paid' ? 'External checkout or access URL' : isImage ? 'Destination URL (optional)' : block.type === 'video' ? 'YouTube or Vimeo URL' : block.type === 'podcast' ? 'Podcast or episode URL' : block.type === 'affiliate' ? 'Recommended product URL' : block.type === 'product' ? 'Product page URL' : 'Destination URL'}<input type="url" placeholder="https://" value={block.url || ''} onChange={(event) => onChange({ url: event.target.value })} /></label>}
    </>}
    {(block.type === 'product' || block.access === 'paid') && <label>{block.access === 'paid' ? 'Price (INR)' : 'Product price (INR, optional)'}<input inputMode="decimal" placeholder="499" value={block.price || ''} onChange={(event) => onChange({ price: event.target.value })} /></label>}
    {isAffiliate && <label>Disclosure<input maxLength={160} value={block.disclosure || ''} onChange={(event) => onChange({ disclosure: event.target.value })} /></label>}
    {block.type !== 'hero' && <button className="remove-content" onClick={onRemove}>Remove from page</button>}
  </section>;
}

function AppointmentSettings({ availability, onChange }) {
  const updateDay = (dayNumber, patch) => onChange({
    ...availability,
    weekly: availability.weekly.map((day) => day.day === dayNumber ? { ...day, ...patch } : day),
  });

  return <section className="availability-editor">
    <div><h4>Weekly availability</h4><p>Visitors can book free calls in the timezone you choose.</p></div>
    <label>Timezone<input value={availability.timezone} onChange={(event) => onChange({ ...availability, timezone: event.target.value })} placeholder="Asia/Kolkata" /></label>
    <label>Call length<select value={availability.durationMinutes} onChange={(event) => onChange({ ...availability, durationMinutes: Number(event.target.value) })}><option value={15}>15 minutes</option><option value={30}>30 minutes</option><option value={45}>45 minutes</option><option value={60}>60 minutes</option></select></label>
    <div className="availability-days">{availability.weekly.map((day) => <div className="availability-day" key={day.day}>
      <label className="availability-day-toggle"><input type="checkbox" checked={day.enabled} onChange={(event) => updateDay(day.day, { enabled: event.target.checked })} /><span>{WEEKDAYS[day.day - 1].label}</span></label>
      <input aria-label={`${WEEKDAYS[day.day - 1].label} start time`} type="time" value={day.start} disabled={!day.enabled} onChange={(event) => updateDay(day.day, { start: event.target.value })} />
      <span>to</span>
      <input aria-label={`${WEEKDAYS[day.day - 1].label} end time`} type="time" value={day.end} disabled={!day.enabled} onChange={(event) => updateDay(day.day, { end: event.target.value })} />
    </div>)}</div>
    <p className="availability-note">Bookings are free and confirmed immediately. Paid bookings are disabled until checkout is connected.</p>
  </section>;
}

function SocialEditor({ links, onAdd, onChange, onRemove }) {
  return <section className="social-editor">
    <div className="editor-panel-heading"><div><h3>Social profiles</h3><span>Give people another place to find you.</span></div><button className="small-action" onClick={onAdd}>Add social</button></div>
    {links.length === 0 ? <p className="empty-social">No socials added yet.</p> : links.map((link) => <div className="social-row" key={link.id}>
      <label>Platform<select value={link.platform} onChange={(event) => onChange(link.id, { platform: event.target.value })}>{SOCIAL_PLATFORMS.map((platform) => <option key={platform}>{platform}</option>)}</select></label>
      <label>Profile URL<input type="url" placeholder="https://" value={link.url} onChange={(event) => onChange(link.id, { url: event.target.value })} /></label>
      <button className="remove-link" aria-label={`Remove ${link.platform}`} onClick={() => onRemove(link.id)}>Remove</button>
    </div>)}
  </section>;
}

function ImageInput({ label, value, onChange, supabase, userId }) {
  const fileInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const acceptedTypes = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/avif': 'avif',
  };
  const previewUrl = normalizeWebUrl(value);

  async function uploadImage(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!acceptedTypes[file.type]) {
      setError('Choose a JPG, PNG, WebP, or AVIF image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Images must be 5 MB or smaller.');
      return;
    }

    setUploading(true);
    setError('');
    const path = `${userId}/${crypto.randomUUID()}.${acceptedTypes[file.type]}`;
    try {
      const { data, error: uploadError } = await supabase.storage.from('creator-media').upload(path, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) {
        const message = uploadError.message || 'Storage request failed.';
        if (/bucket.*not found/i.test(message)) {
          setError('Creator image storage is not configured. Run supabase/migrations/20261211030000_creator_media_storage.sql in the Supabase SQL editor.');
        } else if (/row-level security|policy/i.test(message)) {
          setError('Supabase blocked this upload. Apply the creator media storage migration and make sure you are signed in.');
        } else {
          setError(`Could not upload this image: ${message}`);
        }
        return;
      }
      const publicUrl = supabase.storage.from('creator-media').getPublicUrl(data.path).data?.publicUrl;
      if (!publicUrl) {
        setError('The upload completed, but Fanatic could not get its public image URL.');
        return;
      }
      onChange(publicUrl);
    } catch (requestError) {
      setError(`Could not upload this image: ${requestError.message}`);
    } finally {
      setUploading(false);
    }
  }

  return <div className="image-input">
    <label className="design-field">{label} URL<input type="url" placeholder="https://" value={value} onChange={(event) => { setError(''); onChange(event.target.value); }} /></label>
    <div className="image-upload-row"><input ref={fileInput} className="image-file-input" type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={uploadImage} /><button type="button" className="small-action" disabled={uploading} onClick={() => fileInput.current?.click()}>{uploading ? 'Uploading image…' : 'Upload image'}</button><span>JPG, PNG, WebP, or AVIF. Max 5 MB. Published images are public.</span></div>
    {error && <p className="image-input-error" role="alert">{error}</p>}
    {previewUrl && <img className="image-input-preview" src={previewUrl} alt="" loading="lazy" />}
  </div>;
}

function DownloadFileInput({ value, fileName, fileSize, onChange, supabase, userId }) {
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
    if (!acceptedTypes[file.type]) {
      setError('Choose a PDF, ZIP, MP3, M4A, or MP4 file.');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('Files must be 50 MB or smaller.');
      return;
    }

    setUploading(true);
    setError('');
    const safeName = file.name.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(-120) || `download.${acceptedTypes[file.type]}`;
    const path = `${userId}/${crypto.randomUUID()}-${safeName}`;
    try {
      const { data, error: uploadError } = await supabase.storage.from('creator-downloads').upload(path, file, {
        cacheControl: '3600',
        contentType: file.type,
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
    {fileName ? <div className="download-file-status"><div><b>{fileName}</b><span>{formattedSize || 'File uploaded'}</span></div><button className="small-action" type="button" onClick={() => onChange({ filePath: '', fileName: '', fileSize: 0 })}>Remove file</button></div> : <p className="empty-social">Upload the file visitors will receive.</p>}
    <input ref={fileInput} className="image-file-input" type="file" accept=".pdf,.zip,.mp3,.m4a,.mp4,application/pdf,application/zip,audio/mpeg,audio/mp4,video/mp4" onChange={uploadFile} />
    <button className="small-action" type="button" disabled={uploading} onClick={() => fileInput.current?.click()}>{uploading ? 'Uploading file…' : fileName ? 'Replace file' : 'Upload file'}</button>
    {error && <p className="image-input-error" role="alert">{error}</p>}
  </section>;
}

function TemplatePreviewCard({ template, selected, onSelect, preview }) {
  const example = TEMPLATE_EXAMPLES[template.id];
  const profile = { id: `preview-${template.id}-profile`, type: 'hero', title: example.name, copy: example.description, active: true };
  const blocks = example.blocks.map((block, index) => ({
    ...block,
    id: `preview-${template.id}-${index}`,
    label: typeDetails(block.type)?.label || block.type,
    active: true,
  }));
  const previewDesign = normalizeDesign({
    ...template,
    template: template.id,
    avatarUrl: example.avatar,
    heroImage: example.cover,
    heroOverlay: template.heroOverlay,
  });

  return <article className={`template-option ${selected ? 'selected' : ''}`} style={{ '--template-bg': template.background, '--template-surface': template.surface, '--template-accent': template.accent }} onClick={onSelect}>
    <div className="template-preview-canvas" aria-hidden="true">
      <div className={`template-device template-device-${preview.toLowerCase()}`}>
        <div className="template-device-screen">
          <StorefrontPreview
            blocks={[profile, ...blocks]}
            socialLinks={[]}
            previewSocialPlatforms={example.socials}
            design={previewDesign}
            preview={preview}
            variables={designVariables(previewDesign)}
          />
        </div>
        <span className="template-device-camera" />
      </div>
    </div>
    <button className="template-caption" type="button" aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onSelect(); }}>
      <span className="template-caption-copy"><b>{template.name}</b><small>{template.description}</small></span>
      <span className="template-selected-label">{selected ? 'Selected' : 'Use template'}</span>
    </button>
  </article>;
}

function DesignEditor({ design, supabase, userId, preview, onPreviewChange, onChange, onPreset, onTemplate }) {
  const controls = [
    { key: 'background', label: 'Page background' },
    { key: 'text', label: 'Text' },
    { key: 'surface', label: 'Content surface' },
    { key: 'accent', label: 'Accent' },
  ];

  return <div className="design-editor">
    <header className="design-editor-intro">
      <span>VISUAL DIRECTION</span>
      <h2>The look and feel</h2>
      <p>Start with a template, then shape every detail around your work.</p>
    </header>
    <section className="design-section template-section">
      <div className="editor-panel-heading template-heading"><div><h3>Start with a page template</h3><span>Preview each look on phone, tablet, or web.</span></div><PreviewDeviceSelector preview={preview} onChange={onPreviewChange} label="Template preview device" /></div>
      <div className="template-list">{DESIGN_TEMPLATES.map((template) => <TemplatePreviewCard
        key={template.id}
        template={template}
        selected={design.template === template.id}
        preview={preview}
        onSelect={() => onTemplate(template)}
      />)}</div>
    </section>
    <section className="design-section">
      <div className="editor-panel-heading"><div><h3>Cover and profile</h3><span>Use your own image or a color-led cover.</span></div></div>
      <ImageInput label="Cover image" value={design.heroImage} onChange={(heroImage) => onChange({ heroImage })} supabase={supabase} userId={userId} />
      <div className="cover-controls">
        <label className="design-field">Image overlay <span>{design.heroOverlay}%</span><input type="range" min="0" max="90" step="5" value={design.heroOverlay} onChange={(event) => onChange({ heroOverlay: Number(event.target.value) })} /></label>
        <ImageInput label="Profile photo" value={design.avatarUrl} onChange={(avatarUrl) => onChange({ avatarUrl })} supabase={supabase} userId={userId} />
      </div>
      <div className="design-control-grid">
        <label>Hero alignment<select value={design.heroAlignment} onChange={(event) => onChange({ heroAlignment: event.target.value })}><option value="left">Left aligned</option><option value="center">Centered</option></select></label>
        <label>Hero height<select value={design.heroHeight} onChange={(event) => onChange({ heroHeight: event.target.value })}><option value="compact">Compact</option><option value="regular">Regular</option><option value="tall">Tall</option></select></label>
        <label>Image focus<select value={design.heroPosition} onChange={(event) => onChange({ heroPosition: event.target.value })}><option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option></select></label>
        <label>Hero text<select value={design.heroTextColor} onChange={(event) => onChange({ heroTextColor: event.target.value })}><option value="dark">Dark text</option><option value="light">Light text</option></select></label>
        <label>Profile photo shape<select value={design.avatarShape} onChange={(event) => onChange({ avatarShape: event.target.value })}><option value="circle">Circle</option><option value="rounded">Rounded</option><option value="square">Square</option></select></label>
      </div>
    </section>
    <section className="design-section">
      <div className="editor-panel-heading"><div><h3>Colors and components</h3><span>Fine-tune the template without losing your layout.</span></div></div>
      <div className="color-grid">{controls.map((control) => <label className="color-control" key={control.key}>{control.label}<span><input type="color" value={design[control.key]} onChange={(event) => onChange({ [control.key]: event.target.value })} /><code>{design[control.key]}</code></span></label>)}</div>
      <div className="design-control-grid">
        <label>Typography<select value={design.font} onChange={(event) => onChange({ font: event.target.value })}><option value="editorial">Editorial serif</option><option value="sans">Modern sans</option><option value="system">System</option></select></label>
        <label>Content layout<select value={design.layout} onChange={(event) => onChange({ layout: event.target.value })}><option value="stack">Stacked</option><option value="grid">Two-column grid</option><option value="masonry">Masonry gallery</option><option value="carousel">Horizontal carousel</option><option value="compact">Compact list</option></select></label>
        <label>Link treatment<select value={design.buttonStyle} onChange={(event) => onChange({ buttonStyle: event.target.value })}><option value="card">Surface cards</option><option value="filled">Accent buttons</option><option value="outline">Outlined</option></select></label>
        <label>Corner shape<select value={design.corners} onChange={(event) => onChange({ corners: event.target.value })}><option value="soft">Soft</option><option value="sharp">Square</option><option value="pill">Pill</option></select></label>
        <label>Social links<select value={design.socialStyle} onChange={(event) => onChange({ socialStyle: event.target.value })}><option value="pill">Button links</option><option value="text">Text links</option><option value="icons">Icon row</option></select></label>
        <label>Section treatment<select value={design.sectionStyle} onChange={(event) => onChange({ sectionStyle: event.target.value })}><option value="cards">Cards</option><option value="editorial">Editorial rows</option><option value="gallery">Image gallery</option></select></label>
      </div>
    </section>
    <section className="design-section">
      <div className="editor-panel-heading"><div><h3>Color palettes</h3><span>Apply a palette while keeping your template layout.</span></div></div>
      <div className="preset-list">{DESIGN_PRESETS.map((preset) => <button key={preset.name} className="preset-option" onClick={() => onPreset(preset)}><span className="preset-swatches"><i style={{ background: preset.background }} /><i style={{ background: preset.surface }} /><i style={{ background: preset.accent }} /></span><b>{preset.name}</b></button>)}</div>
    </section>
  </div>;
}

function StorefrontPreview({ blocks, socialLinks, design, preview, variables, interactive = false, onBook, onDownload, onWebinar, onTrackClick, previewSocialPlatforms = [] }) {
  const profile = blocks.find((block) => block.type === 'hero');
  const visibleBlocks = blocks.filter((block) => block.active && block.type !== 'hero');
  const safeDesign = normalizeDesign(design);
  const avatarUrl = normalizeWebUrl(safeDesign.avatarUrl);
  const sections = visibleBlocks.reduce((groups, block) => {
    const title = block.sectionTitle?.trim() || '';
    const lastGroup = groups.at(-1);
    if (!lastGroup || lastGroup.title !== title) groups.push({ title, blocks: [block] });
    else lastGroup.blocks.push(block);
    return groups;
  }, []);

  return <div className={`storefront ${preview.toLowerCase()} template-${safeDesign.template} layout-${safeDesign.layout} links-${safeDesign.buttonStyle} corners-${safeDesign.corners} hero-align-${safeDesign.heroAlignment} hero-text-${safeDesign.heroTextColor} hero-height-${safeDesign.heroHeight} avatar-${safeDesign.avatarShape} social-${safeDesign.socialStyle} section-style-${safeDesign.sectionStyle} ${safeDesign.heroImage ? 'hero-has-image' : ''}`} style={variables}>
    <div className="store-top"><span className="store-mark">{(profile?.title || 'F').slice(0, 1)}</span><span className="store-handle">@your-page</span></div>
    <div className="store-intro">
      <div className="store-avatar">{avatarUrl ? <img src={avatarUrl} alt="" loading="lazy" /> : (profile?.title || 'F').slice(0, 1)}</div>
      <h2>{profile?.title || 'Your name'}</h2>
      <p>{profile?.copy}</p>
      {previewSocialPlatforms.length > 0 ? <div className={`store-socials template-social-preview template-social-preview-${safeDesign.socialStyle}`} aria-hidden="true">{previewSocialPlatforms.map((platform) => <span className={safeDesign.socialStyle === 'icons' ? 'social-icon-mark' : ''} key={platform}>{safeDesign.socialStyle === 'icons' ? <SocialIcon platform={platform} /> : platform}</span>)}</div> : socialLinks.length > 0 && <nav className="store-socials" aria-label="Social profiles">{socialLinks.filter((link) => normalizeWebUrl(link.url)).map((link) => <a key={link.id} href={normalizeWebUrl(link.url)} target="_blank" rel="noopener noreferrer" aria-label={link.platform} title={link.platform} onClick={interactive ? () => onTrackClick?.('social_click', link.id) : undefined}>{safeDesign.socialStyle === 'icons' ? <span className="social-icon-mark" aria-hidden="true"><SocialIcon platform={link.platform} /></span> : <>{link.platform}<span aria-hidden="true">↗</span></>}</a>)}</nav>}
    </div>
    <div className="store-sections">{sections.map((group, index) => <section className="store-section" key={`${group.title}-${index}`}>
      {group.title && <h3 className="store-section-title">{group.title}</h3>}
      <div className="store-links">{group.blocks.map((block) => <PublicBlock key={block.id} block={block} interactive={interactive} onBook={onBook} onDownload={onDownload} onWebinar={onWebinar} onTrackClick={onTrackClick} />)}</div>
    </section>)}</div>
    <div className="store-footer">Made with <b>fanatic</b></div>
  </div>;
}

function PublicBlock({ block, interactive, onBook, onDownload, onWebinar, onTrackClick }) {
  const url = normalizeWebUrl(block.url);
  const imageUrl = normalizeWebUrl(block.imageUrl);
  const videoUrl = block.type === 'video' ? getVideoEmbedUrl(block.url) : null;
  const isPaid = block.access === 'paid';
  const action = block.type === 'booking' ? 'Choose a time' : block.type === 'download' ? (block.access === 'lead' ? 'Get the free download' : 'Download file') : block.type === 'webinar' ? 'Register for free' : isPaid ? 'Continue to external checkout' : block.type === 'podcast' ? 'Listen' : block.type === 'video' ? 'Watch' : block.type === 'product' ? 'View product' : block.type === 'affiliate' ? 'View recommendation' : block.type === 'course' ? 'View course' : block.type === 'image' ? (url ? 'Open image' : '') : 'Open link';
  const webinarDate = block.type === 'webinar' ? formatWebinarDate(block) : '';
  const content = <>{imageUrl && <img className="store-item-image" src={imageUrl} alt={block.title || ''} loading="lazy" />}<span className="item-kind">{typeDetails(block.type)?.label || block.label}</span><b>{block.title}</b><small>{block.copy}</small>{block.type === 'webinar' && webinarDate && <small className="webinar-date">{webinarDate} · {block.timezone}</small>}{block.type === 'download' && block.fileName && <small className="download-file-name">{block.fileName}</small>}{block.type === 'affiliate' && <small className="affiliate-disclosure">{block.disclosure}</small>}{(block.type === 'product' || isPaid) && block.price && <strong className="item-price">₹{block.price}</strong>}{action && <span className="item-action">{action} ↗</span>}</>;

  if (block.type === 'booking' && interactive) {
    return <button className="store-item booking-action" type="button" onClick={() => { onTrackClick?.('content_click', block.id); onBook?.(block); }}>{content}</button>;
  }

  if (block.type === 'download' && interactive) {
    return <button className="store-item booking-action" type="button" onClick={() => { onTrackClick?.('content_click', block.id); onDownload?.(block); }}>{content}</button>;
  }

  if (block.type === 'webinar' && interactive) {
    return <button className="store-item booking-action" type="button" onClick={() => { onTrackClick?.('content_click', block.id); onWebinar?.(block); }}>{content}</button>;
  }

  if (block.type === 'video' && videoUrl) {
    if (!isPaid) return <article className="store-item video-item"><div className="video-frame"><iframe src={videoUrl} title={block.title} loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen /></div><div className="item-copy"><span className="item-kind">Video</span><b>{block.title}</b><small>{block.copy}</small></div></article>;
  }

  if (interactive && url) return <a className="store-item" href={url} target="_blank" rel={block.type === 'affiliate' ? 'noopener noreferrer sponsored' : 'noopener noreferrer'} onClick={() => onTrackClick?.('content_click', block.id)}>{content}</a>;
  return <article className="store-item">{content}</article>;
}

function formatWebinarDate(block) {
  const timestamp = Date.parse(block.startsAt || '');
  if (!Number.isFinite(timestamp)) return '';
  try {
    return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: block.timezone }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

function BlockPicker({ onClose, onAdd }) {
  return <div className="modal-backdrop" onClick={onClose}><section className="block-picker" role="dialog" aria-modal="true" aria-labelledby="block-picker-title" onClick={(event) => event.stopPropagation()}>
    <button className="close" aria-label="Close" onClick={onClose}>×</button><span className="eyebrow">ADD TO YOUR PAGE</span><h2 id="block-picker-title">What would you like to share?</h2><p>Choose a category. You can edit its details before publishing.</p>
    <div className="category-grid">{BLOCK_CATALOG.map((item) => <button className="category-option" key={item.type} onClick={() => onAdd(item.type)}><span className={`category-mark ${item.type}`}>{item.label.slice(0, 2).toUpperCase()}</span><b>{item.label}</b><small>{item.detail}</small><span className="category-arrow">Add ↗</span></button>)}</div>
  </section></div>;
}

function AuthShowcase() {
  return <aside className="auth-showcase" aria-label="Example creator page">
    <div className="auth-showcase-brand">
      <div className="wordmark">fanatic<span>°</span></div>
      <span>Creator studio</span>
    </div>
    <div className="auth-showcase-copy">
      <span className="eyebrow">FOR INDEPENDENT CREATORS</span>
      <h2>A home for your work.</h2>
      <p>Bring your work, audio, products, and appointments together.</p>
    </div>
    <div className="auth-preview-frame">
      <StorefrontPreview
        blocks={authPreviewBlocks}
        socialLinks={[]}
        design={DEFAULT_DESIGN}
        preview="Desktop"
        variables={designVariables(DEFAULT_DESIGN)}
      />
    </div>
  </aside>;
}

function AuthScreen({ onSubmit, busy, notice, error, initialMode = 'signup' }) {
  const [mode, setMode] = useState(initialMode);
  const [signupStep, setSignupStep] = useState(1);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [validationError, setValidationError] = useState('');
  const [signupSocials, setSignupSocials] = useState([{ id: crypto.randomUUID(), platform: 'Instagram', url: '' }]);

  const getSignupDetailsError = () => {
    if (!name.trim()) return 'Enter your name to create an account.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
    if (password.length < 8) return 'Use a password with at least 8 characters.';
    if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(slugify(handle))) {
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

  const submit = (event) => {
    event.preventDefault();
    setValidationError('');
    if (mode === 'signup') {
      if (signupStep === 1) {
        const detailsError = getSignupDetailsError();
        if (detailsError) {
          setValidationError(detailsError);
          return;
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
      <div className="wordmark auth-wordmark">fanatic<span>°</span></div>
      <div className="auth-card-heading">
        <span className="eyebrow">{mode === 'signup' ? signupStep === 1 ? 'YOUR CREATOR STUDIO' : 'STEP 2 OF 2' : mode === 'recovery' ? 'ACCOUNT RECOVERY' : mode === 'reset' ? 'PASSWORD RESET' : 'WELCOME BACK'}</span>
        <h1>{mode === 'signup' ? signupStep === 1 ? 'Create your studio.' : 'Add your socials.' : mode === 'recovery' ? 'Choose a new password.' : mode === 'reset' ? 'Reset your password.' : 'Good to see you again.'}</h1>
        <p>{mode === 'signup' ? signupStep === 1 ? 'Set up your page and start sharing what you make.' : 'Add profile links for your Fanatic page. You can skip this and add them later.' : mode === 'recovery' ? 'Set a new password to get back into your studio.' : mode === 'reset' ? 'Enter your account email and we’ll send a reset link.' : 'Sign in to pick up where you left off.'}</p>
      </div>
      <form onSubmit={submit}>
        {mode === 'signup' && signupStep === 1 && <>
          <label>Your name<input autoComplete="name" maxLength={80} required value={name} onChange={(event) => { setName(event.target.value); if (!handle) setHandle(slugify(event.target.value)); }} /></label>
          <label>Your page address<div className="handle-input"><span>fanatic.page/s/</span><input autoComplete="off" required minLength={3} maxLength={30} value={handle} onChange={(event) => setHandle(slugify(event.target.value))} /></div></label>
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
              <button className="signup-social-remove" type="button" aria-label={`Remove ${social.platform}`} onClick={() => setSignupSocials((current) => current.filter((item) => item.id !== social.id))}>Remove</button>
            </div>;
          })}
          <button className="signup-social-add" type="button" onClick={addSignupSocial} disabled={signupSocials.length >= SOCIAL_PLATFORMS.length}>+ Add another profile</button>
          <p className="signup-social-note">These are public profile links, not account connections. Fanatic never signs in to your social accounts.</p>
        </div>}
        {(validationError || error) && <div className="auth-error" role="alert">{validationError || error}</div>}
        {notice && <div className="auth-notice" role="status">{notice}</div>}
        {mode === 'signup' && signupStep === 2 && <div className="signup-step-actions">
          <button className="signup-back" type="button" onClick={() => { setSignupStep(1); setValidationError(''); }}>Back</button>
          <button className="publish auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Create account'}</button>
        </div>}
        {!(mode === 'signup' && signupStep === 2) && <button className="publish auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Continue' : mode === 'recovery' ? 'Update password' : mode === 'reset' ? 'Send reset link' : 'Sign in'}</button>}
      </form>
      {mode === 'signup' && signupStep === 2 && <button className="auth-switch signup-skip" type="button" disabled={busy} onClick={() => finishSignup([])}>Skip for now</button>}
      {mode === 'signin' && <button className="auth-switch" type="button" onClick={() => switchMode('reset')}>Forgot your password?</button>}
      {mode === 'reset' && <button className="auth-switch" type="button" onClick={() => switchMode('signin')}>Back to sign in</button>}
      {(mode === 'signup' || mode === 'signin') && <button className="auth-switch" type="button" onClick={() => switchMode(mode === 'signup' ? 'signin' : 'signup')}>{mode === 'signup' ? 'Already have an account? Sign in' : 'New to Fanatic? Create an account'}</button>}
    </section>
  </main>;
}

function PublicStorefront({ supabase, handle }) {
  const [store, setStore] = useState(null);
  const [loading, setLoading] = useState(Boolean(supabase));
  const [error, setError] = useState('');
  const [bookingBlock, setBookingBlock] = useState(null);
  const [downloadBlock, setDownloadBlock] = useState(null);
  const [webinarBlock, setWebinarBlock] = useState(null);
  const viewTracked = useRef(false);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    supabase.rpc('get_published_storefront', { p_storefront_handle: handle })
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(`Could not load this page: ${readError.message}`);
      else {
        const publishedStore = data?.[0] ?? null;
        if (publishedStore?.handle && publishedStore.handle !== handle) {
          const currentUrl = new URL(window.location.href);
          currentUrl.pathname = `/s/${publishedStore.handle}`;
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
        }
        setStore(publishedStore);
      }
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load this page: ${requestError.message}`);
        setLoading(false);
      });
    return () => { active = false; };
  }, [handle, supabase]);

  useEffect(() => {
    if (!store || !supabase || viewTracked.current) return;
    viewTracked.current = true;
    supabase.rpc('record_creator_storefront_event', {
      p_storefront_handle: store.handle || handle,
      p_event_type: 'page_view',
      p_block_id: null,
      p_source: getAnalyticsSource(),
    }).then(({ error: trackingError }) => {
      if (trackingError) console.error(`Could not record this storefront view: ${trackingError.message}`);
    }).catch((trackingError) => {
      console.error(`Could not record this storefront view: ${trackingError.message}`);
    });
  }, [handle, store, supabase]);

  if (loading) return <div className="screen-loading">Loading page…</div>;
  if (!supabase) return <SetupScreen />;
  if (error) return <div className="public-message"><h1>Page unavailable</h1><p>{error}</p></div>;
  if (!store) return <div className="public-message"><h1>This page isn’t live yet.</h1><p>It may be unpublished or the address may be incorrect.</p><a href="/">Go to Fanatic</a></div>;

  const design = normalizeDesign(store.design);
  const blocks = Array.isArray(store.blocks) ? store.blocks : [];
  const socialLinks = Array.isArray(store.social_links) ? store.social_links : [];
  const profile = {
    id: 'published-profile',
    type: 'hero',
    title: store.display_name,
    copy: store.bio,
    active: true,
  };
  const trackEvent = (eventType, blockId) => {
    supabase.rpc('record_creator_storefront_event', {
      p_storefront_handle: store.handle || handle,
      p_event_type: eventType,
      p_block_id: blockId,
      p_source: getAnalyticsSource(),
    }).then(({ error: trackingError }) => {
      if (trackingError) console.error(`Could not record this storefront interaction: ${trackingError.message}`);
    }).catch((trackingError) => {
      console.error(`Could not record this storefront interaction: ${trackingError.message}`);
    });
  };

  return <main className={`public-page layout-${design.layout}`} style={designVariables(design)}>
    <StorefrontPreview blocks={[profile, ...blocks]} socialLinks={socialLinks} design={design} preview="Desktop" variables={designVariables(design)} interactive onBook={setBookingBlock} onDownload={setDownloadBlock} onWebinar={setWebinarBlock} onTrackClick={trackEvent} />
    {bookingBlock && <BookingDialog supabase={supabase} handle={store.handle || handle} block={bookingBlock} onClose={() => setBookingBlock(null)} />}
    {downloadBlock && <DownloadDialog supabase={supabase} handle={store.handle || handle} block={downloadBlock} onClose={() => setDownloadBlock(null)} />}
    {webinarBlock && <WebinarDialog supabase={supabase} handle={store.handle || handle} block={webinarBlock} onClose={() => setWebinarBlock(null)} />}
  </main>;
}

function PublicLandingPage({ supabase, handle, slug }) {
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(Boolean(supabase));
  const [error, setError] = useState('');
  const viewTracked = useRef(false);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    let active = true;
    supabase.rpc('get_published_landing_page', {
      p_storefront_handle: handle,
      p_slug: slug,
    }).then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(`Could not load this page: ${readError.message}`);
      else {
        const publishedPage = data?.[0] ?? null;
        if (publishedPage?.creator_handle && publishedPage.creator_handle !== handle) {
          window.history.replaceState({}, '', `/p/${publishedPage.creator_handle}/${publishedPage.slug}`);
        }
        setPage(publishedPage);
      }
      setLoading(false);
    }).catch((requestError) => {
      if (!active) return;
      setError(`Could not load this page: ${requestError.message}`);
      setLoading(false);
    });
    return () => { active = false; };
  }, [handle, slug, supabase]);

  useEffect(() => {
    if (!page || !supabase || viewTracked.current) return;
    viewTracked.current = true;
    supabase.rpc('record_creator_storefront_event', {
      p_storefront_handle: page.creator_handle,
      p_event_type: 'landing_page_view',
      p_block_id: page.slug,
      p_source: getAnalyticsSource(),
    }).then(({ error: trackingError }) => {
      if (trackingError) console.error(`Could not record this landing page view: ${trackingError.message}`);
    }).catch((trackingError) => {
      console.error(`Could not record this landing page view: ${trackingError.message}`);
    });
  }, [page, supabase]);

  useEffect(() => {
    if (!page) return undefined;
    const previousTitle = document.title;
    document.title = `${page.title} | ${page.creator_name}`;
    return () => { document.title = previousTitle; };
  }, [page]);

  if (loading) return <div className="screen-loading">Loading page…</div>;
  if (!supabase) return <SetupScreen />;
  if (error) return <div className="public-message"><h1>Page unavailable</h1><p>{error}</p></div>;
  if (!page) return <div className="public-message"><h1>This page isn’t live yet.</h1><p>It may be unpublished or the address may be incorrect.</p><a href="/">Go to Fanatic</a></div>;

  const design = normalizeDesign({ ...page.design, heroImage: page.image_url || page.design?.heroImage });
  const profile = { id: 'landing-page-profile', type: 'hero', title: page.title, copy: page.description, active: true };
  const ctaUrl = normalizeWebUrl(page.cta_url);
  const cta = {
    id: page.slug,
    type: 'link',
    label: 'Landing page link',
    title: page.cta_text,
    copy: '',
    url: ctaUrl || '',
    active: Boolean(ctaUrl),
  };
  const trackClick = (eventType, blockId) => {
    supabase.rpc('record_creator_storefront_event', {
      p_storefront_handle: page.creator_handle,
      p_event_type: eventType === 'content_click' ? 'landing_page_click' : eventType,
      p_block_id: page.slug,
      p_source: getAnalyticsSource(),
    }).then(({ error: trackingError }) => {
      if (trackingError) console.error(`Could not record this landing page interaction: ${trackingError.message}`);
    }).catch((trackingError) => {
      console.error(`Could not record this landing page interaction: ${trackingError.message}`);
    });
  };

  return <main className={`public-page layout-${design.layout}`} style={designVariables(design)}>
    <StorefrontPreview blocks={[profile, cta]} socialLinks={[]} design={design} preview="Desktop" variables={designVariables(design)} interactive onTrackClick={trackClick} />
  </main>;
}

function BookingDialog({ supabase, handle, block, onClose }) {
  const availability = normalizeAvailability(block.availability);
  const dateKeys = getCalendarDateKeys(availability.timezone);
  const [slots, setSlots] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedSlot, setSelectedSlot] = useState('');
  const [slotLoading, setSlotLoading] = useState(true);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [error, setError] = useState('');
  const [booked, setBooked] = useState(null);

  useEffect(() => {
    let active = true;
    supabase.rpc('get_available_appointment_slots', {
      p_storefront_handle: handle,
      p_block_id: block.id,
      p_days: 14,
    }).then(({ data, error: readError }) => {
      if (!active) return;
      if (readError) setError(`Could not load appointment times: ${readError.message}`);
      else {
        const availableSlots = Array.isArray(data) ? data : [];
        setSlots(availableSlots);
        setSelectedDate(availableSlots[0]?.slot_date || '');
      }
      setSlotLoading(false);
    }).catch((requestError) => {
      if (!active) return;
      setError(`Could not load appointment times: ${requestError.message}`);
      setSlotLoading(false);
    });
    return () => { active = false; };
  }, [block.id, handle, supabase]);

  const dateSlots = slots.filter((slot) => slot.slot_date === selectedDate);

  async function submitBooking(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBookingBusy(true);
    setError('');
    try {
      const { data, error: bookingError } = await supabase.rpc('create_creator_appointment', {
        p_storefront_handle: handle,
        p_block_id: block.id,
        p_slot_start: selectedSlot,
        p_customer_name: form.get('customer_name'),
        p_customer_email: form.get('customer_email'),
        p_customer_note: form.get('customer_note') || '',
      });
      if (bookingError) setError(`Could not confirm your booking: ${bookingError.message}`);
      else setBooked({ id: data, slot: slots.find((slot) => slot.slot_start === selectedSlot) });
    } catch (requestError) {
      setError(`Could not confirm your booking: ${requestError.message}`);
    } finally {
      setBookingBusy(false);
    }
  }

  function downloadCalendarInvite() {
    if (!booked?.slot) return;
    const escapeText = (value) => String(value).replace(/\\/g, '\\\\').replace(/[,;]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n');
    const asIcsDate = (value) => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const start = new Date(booked.slot.slot_start);
    const end = new Date(start.getTime() + booked.slot.duration_minutes * 60_000);
    const content = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Fanatic//Appointment//EN',
      'BEGIN:VEVENT',
      `UID:${escapeText(booked.id)}@fanatic`,
      `DTSTAMP:${asIcsDate(new Date().toISOString())}`,
      `DTSTART:${asIcsDate(start.toISOString())}`,
      `DTEND:${asIcsDate(end.toISOString())}`,
      `SUMMARY:${escapeText(block.title)}`,
      `DESCRIPTION:${escapeText(block.copy || '')}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const file = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const fileUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = 'fanatic-appointment.ics';
    link.click();
    URL.revokeObjectURL(fileUrl);
  }

  return <div className="booking-backdrop" onClick={onClose}>
    <section className="booking-dialog" role="dialog" aria-modal="true" aria-labelledby="booking-title" onClick={(event) => event.stopPropagation()}>
      <button className="booking-close" type="button" aria-label="Close booking dialog" onClick={onClose}>×</button>
      {booked ? <div className="booking-confirmation">
        <span className="booking-eyebrow">BOOKING CONFIRMED</span>
        <h2 id="booking-title">{block.title}</h2>
        <p>Your call is booked for {formatCalendarDate(booked.slot.slot_date, { weekday: 'long', month: 'long', day: 'numeric' })} at {new Intl.DateTimeFormat('en-IN', { timeZone: availability.timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(booked.slot.slot_start))} ({availability.timezone}).</p>
        <button className="booking-submit" type="button" onClick={downloadCalendarInvite}>Add to calendar</button>
      </div> : <>
        <span className="booking-eyebrow">SCHEDULE WITH THE CREATOR</span>
        <h2 id="booking-title">{block.title}</h2>
        <p className="booking-description">{block.copy}</p>
        <p className="booking-timezone">Times shown in {availability.timezone}. Calls last {availability.durationMinutes} minutes.</p>
        {slotLoading ? <div className="booking-loading">Loading available times…</div> : <>
          <div className="booking-calendar" aria-label="Choose a date">
            {dateKeys.map((dateKey) => {
              const available = slots.some((slot) => slot.slot_date === dateKey);
              return <button key={dateKey} type="button" disabled={!available} aria-pressed={selectedDate === dateKey} onClick={() => { setSelectedDate(dateKey); setSelectedSlot(''); }}>
                <small>{formatCalendarDate(dateKey, { weekday: 'short' })}</small>
                <b>{formatCalendarDate(dateKey, { day: 'numeric' })}</b>
              </button>;
            })}
          </div>
          {error && <p className="booking-error" role="alert">{error}</p>}
          {!error && slots.length === 0 && <p className="booking-empty">No times are available in the next 14 days.</p>}
          {dateSlots.length > 0 && <div className="booking-times">
            <h3>{formatCalendarDate(selectedDate, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
            <div>{dateSlots.map((slot) => <button key={slot.slot_start} type="button" aria-pressed={selectedSlot === slot.slot_start} onClick={() => setSelectedSlot(slot.slot_start)}>
              {new Intl.DateTimeFormat('en-IN', { timeZone: availability.timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(slot.slot_start))}
            </button>)}</div>
          </div>}
          <form className="booking-form" onSubmit={submitBooking}>
            <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
            <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
            <label>Note for the creator <span>(optional)</span><textarea name="customer_note" rows="2" maxLength={500} /></label>
            {error && <p className="booking-error" role="alert">{error}</p>}
            <button className="booking-submit" type="submit" disabled={!selectedSlot || bookingBusy}>{bookingBusy ? 'Confirming…' : 'Confirm free booking'}</button>
          </form>
        </>}
      </>}
    </section>
  </div>;
}

function DownloadDialog({ supabase, handle, block, onClose }) {
  const requiresLead = block.access === 'lead';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function requestDownload(event) {
    event?.preventDefault();
    const form = event ? new FormData(event.currentTarget) : null;
    setBusy(true);
    setError('');
    try {
      const { data, error: requestError } = await supabase.functions.invoke('deliver-free-download', {
        body: {
          handle,
          blockId: block.id,
          name: form?.get('customer_name') || '',
          email: form?.get('customer_email') || '',
          marketingConsent: form?.get('marketing_consent') === 'on',
          source: getAnalyticsSource(),
        },
      });
      if (requestError) throw requestError;
      if (!data?.signedUrl) throw new Error(data?.error || 'The download link could not be prepared.');
      window.location.assign(data.signedUrl);
    } catch (requestError) {
      setError(`Could not prepare your download: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  }

  return <div className="booking-backdrop" onClick={onClose}>
    <section className="booking-dialog" role="dialog" aria-modal="true" aria-labelledby="download-title" onClick={(event) => event.stopPropagation()}>
      <button className="booking-close" type="button" aria-label="Close download dialog" onClick={onClose}>×</button>
      <span className="booking-eyebrow">{requiresLead ? 'FREE RESOURCE' : 'DOWNLOAD'}</span>
      <h2 id="download-title">{block.title}</h2>
      <p className="booking-description">{block.copy}</p>
      {block.fileName && <p className="download-file-note">{block.fileName}</p>}
      {error && <p className="booking-error" role="alert">{error}</p>}
      {requiresLead ? <form className="booking-form" onSubmit={requestDownload}>
        <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
        <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
        <label className="consent-field"><input type="checkbox" name="marketing_consent" /><span>Send me occasional updates from this creator.</span></label>
        <p className="download-privacy-note">Your file opens after signup. Fanatic does not send marketing emails.</p>
        <button className="booking-submit" type="submit" disabled={busy}>{busy ? 'Preparing file…' : 'Get the download'}</button>
      </form> : <button className="booking-submit" type="button" disabled={busy} onClick={() => requestDownload()}>{busy ? 'Preparing file…' : 'Download file'}</button>}
    </section>
  </div>;
}

function WebinarDialog({ supabase, handle, block, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [registration, setRegistration] = useState(null);
  const startsAt = Date.parse(block.startsAt || '');
  const validTimeZone = (() => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: block.timezone }).format();
      return true;
    } catch {
      return false;
    }
  })();
  const dateLabel = Number.isFinite(startsAt) && validTimeZone
    ? new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short', timeZone: block.timezone }).format(new Date(startsAt))
    : 'Time details are unavailable';

  async function submitRegistration(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const { data, error: registrationError } = await supabase.rpc('register_creator_webinar', {
        p_storefront_handle: handle,
        p_block_id: block.id,
        p_customer_name: form.get('customer_name'),
        p_customer_email: form.get('customer_email'),
        p_marketing_consent: form.get('marketing_consent') === 'on',
        p_source: getAnalyticsSource(),
      });
      if (registrationError) throw registrationError;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.registration_id || !normalizeWebUrl(result.meeting_url)) throw new Error('Registration confirmation was incomplete.');
      setRegistration(result);
    } catch (requestError) {
      setError(`Could not register for this webinar: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  }

  return <div className="booking-backdrop" onClick={onClose}>
    <section className="booking-dialog" role="dialog" aria-modal="true" aria-labelledby="webinar-title" onClick={(event) => event.stopPropagation()}>
      <button className="booking-close" type="button" aria-label="Close webinar registration" onClick={onClose}>×</button>
      {registration ? <>
        <span className="booking-eyebrow">REGISTRATION CONFIRMED</span>
        <h2 id="webinar-title">{block.title}</h2>
        <p className="booking-description">{dateLabel} ({block.timezone})</p>
        <p>Your place is saved. Keep this meeting link for the session.</p>
        <a className="booking-submit webinar-meeting-link" href={normalizeWebUrl(registration.meeting_url)} target="_blank" rel="noopener noreferrer">Open meeting link</a>
        <p className="download-privacy-note">Fanatic does not send confirmation emails or calendar reminders.</p>
      </> : <>
        <span className="booking-eyebrow">FREE WEBINAR</span>
        <h2 id="webinar-title">{block.title}</h2>
        <p className="booking-description">{block.copy}</p>
        <p className="booking-timezone">{dateLabel} ({block.timezone})</p>
        {error && <p className="booking-error" role="alert">{error}</p>}
        <form className="booking-form" onSubmit={submitRegistration}>
          <label>Your name<input name="customer_name" autoComplete="name" maxLength={100} required /></label>
          <label>Email address<input name="customer_email" type="email" autoComplete="email" maxLength={254} required /></label>
          <label className="consent-field"><input type="checkbox" name="marketing_consent" /><span>Send me occasional updates from this creator.</span></label>
          <button className="booking-submit" type="submit" disabled={busy}>{busy ? 'Saving your place…' : 'Register for free'}</button>
        </form>
      </>}
    </section>
  </div>;
}

function HomeView({ profile, blocks, appointments, loading, error, onNavigate }) {
  const now = Date.now();
  const upcoming = appointments
    .filter((appointment) => appointment.status === 'confirmed' && new Date(appointment.starts_at).getTime() >= now)
    .sort((left, right) => new Date(left.starts_at) - new Date(right.starts_at));
  const recent = [...appointments]
    .sort((left, right) => new Date(right.created_at) - new Date(left.created_at))
    .slice(0, 5);
  const activeContent = blocks.filter((block) => block.active && block.type !== 'hero').length;
  const publicUrl = `/s/${profile.published_handle || profile.handle}`;
  const openPublicPage = profile.published ? <a className="text-button" href={publicUrl} target="_blank" rel="noreferrer">Open your page ↗</a> : null;

  return <section className="dashboard-page">
    <div className="dashboard-welcome">
      <div><p className="dashboard-kicker">Creator studio</p><h2>Welcome, {profile.display_name || 'creator'}.</h2><p>Keep your page current and stay on top of new bookings.</p></div>
      <div className="dashboard-welcome-actions">{openPublicPage}<button className="publish" onClick={() => onNavigate('Storefront')}>{profile.published ? 'Edit storefront' : 'Set up storefront'}</button></div>
    </div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <div className="dashboard-metrics">
      <article className="dashboard-metric"><span>Page status</span><strong>{profile.published ? 'Published' : 'Draft'}</strong><button className="text-button" onClick={() => onNavigate('Storefront')}>{profile.published ? 'Manage page' : 'Finish setup'}</button></article>
      <article className="dashboard-metric"><span>Upcoming calls</span><strong>{loading ? '…' : upcoming.length}</strong><button className="text-button" onClick={() => onNavigate('Appointments')}>View appointments</button></article>
      <article className="dashboard-metric"><span>Active content</span><strong>{activeContent}</strong><button className="text-button" onClick={() => onNavigate('Storefront')}>Edit content</button></article>
    </div>
    <section className="dashboard-section">
      <div className="dashboard-section-heading"><div><h3>Recent bookings</h3><p>Latest appointment requests from your page.</p></div><button className="text-button" onClick={() => onNavigate('Appointments')}>All appointments</button></div>
      {loading ? <div className="management-loading">Loading your latest bookings…</div> : error ? <div className="management-empty"><p>Recent bookings are unavailable.</p><span>Try again after the connection is restored.</span></div> : recent.length === 0 ? <div className="management-empty"><p>No bookings yet.</p><span>Add a calendar invite block to let visitors choose a time.</span><button className="small-action" onClick={() => onNavigate('Storefront')}>Set up booking</button></div> : <div className="dashboard-bookings">{recent.map((appointment) => <article className="dashboard-booking-row" key={appointment.id}>
        <div><b>{appointment.customer_name}</b><span>{appointment.title}</span></div>
        <a href={`mailto:${encodeURIComponent(appointment.customer_email)}`}>{appointment.customer_email}</a>
        <time dateTime={appointment.starts_at}>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: appointment.timezone }).format(new Date(appointment.starts_at))}</time>
      </article>)}</div>}
    </section>
    <div className="dashboard-shortcuts">
      <button onClick={() => onNavigate('Customers')}><b>Customers</b><span>See people who booked with you.</span></button>
      <button onClick={() => onNavigate('Insights')}><b>Insights</b><span>Review page visits and link activity.</span></button>
      <button onClick={() => onNavigate('Settings')}><b>Settings</b><span>Update your page and account details.</span></button>
    </div>
  </section>;
}

function CustomersView({ supabase, userId }) {
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setCustomers([]);
    supabase.rpc('get_creator_customer_summary')
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(`Could not load customers: ${readError.message}`);
        else setCustomers(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load customers: ${requestError.message}`);
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  const filteredCustomers = customers.filter((customer) => {
    const query = search.trim().toLowerCase();
    return !query || customer.customer_name.toLowerCase().includes(query) || customer.customer_email.toLowerCase().includes(query);
  });

  function exportCustomers() {
    const file = new Blob([formatCustomersCsv(filteredCustomers)], { type: 'text/csv;charset=utf-8' });
    const fileUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = 'fanatic-customers.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(fileUrl), 0);
  }

  return <section className="customers-page">
    <div className="management-heading"><div><h2>Customers</h2><p>People who have booked an appointment with you.</p></div><button className="ghost" type="button" onClick={exportCustomers} disabled={loading || filteredCustomers.length === 0}>Export CSV</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <div className="customer-toolbar"><label>Search customers<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or email" /></label><span>{loading ? 'Loading…' : `${filteredCustomers.length} ${filteredCustomers.length === 1 ? 'customer' : 'customers'}`}</span></div>
    {loading ? <div className="management-loading">Loading your customer list…</div> : error ? <div className="management-empty"><p>Customer data is unavailable.</p><span>Try again after the connection is restored.</span></div> : customers.length === 0 ? <div className="management-empty"><p>Your customer list will appear here.</p><span>When someone books a call through your page, their contact details will be saved here.</span></div> : filteredCustomers.length === 0 ? <div className="management-empty"><p>No matching customers.</p><span>Try another name or email address.</span></div> : <div className="customer-list" role="list">
      {filteredCustomers.map((customer) => <article className="customer-row" role="listitem" key={customer.customer_email}>
        <div className="customer-identity"><span className="customer-avatar">{customer.customer_name.slice(0, 1).toUpperCase()}</span><div><b>{customer.customer_name}</b><a href={`mailto:${encodeURIComponent(customer.customer_email)}`}>{customer.customer_email}</a></div></div>
        <div className="customer-activity"><strong>{customer.appointment_count}</strong><span>{Number(customer.appointment_count) === 1 ? 'booking' : 'bookings'}</span></div>
        <div className="customer-activity"><strong>{customer.upcoming_count}</strong><span>upcoming</span></div>
        <time dateTime={customer.last_booked_at}>Last booked {new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(customer.last_booked_at))}</time>
      </article>)}
    </div>}
    <p className="customer-privacy-note">This list contains booking contacts only. Fanatic does not add people to marketing emails.</p>
  </section>;
}

function LeadsView({ supabase, userId, blocks }) {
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
        if (leadResult.error) setError(`Could not load download leads: ${leadResult.error.message}`);
        else if (webinarResult.error) setError(`Could not load webinar leads: ${webinarResult.error.message}`);
        else {
          const downloadLeads = (leadResult.data || []).map((lead) => ({ ...lead, source_type: 'Download' }));
          const webinarLeads = (webinarResult.data || []).map((lead) => ({ ...lead, source_type: 'Webinar' }));
          setLeads([...downloadLeads, ...webinarLeads].sort((left, right) => new Date(right.created_at) - new Date(left.created_at)));
        }
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load leads: ${requestError.message}`);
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

  function exportLeads() {
    const file = new Blob([formatLeadsCsv(filteredLeads)], { type: 'text/csv;charset=utf-8' });
    const fileUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = 'fanatic-leads.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(fileUrl), 0);
  }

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
    <p className="customer-privacy-note">Leads are stored for the creator. Fanatic does not send marketing or delivery emails.</p>
  </section>;
}

function WebinarsView({ supabase, userId, blocks, onAddWebinar }) {
  const [registrations, setRegistrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const webinars = blocks.filter((block) => block.type === 'webinar');
  const webinarById = new Map(webinars.map((block) => [block.id, block]));

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    supabase.from('creator_webinar_registrations')
      .select('id,block_id,customer_name,customer_email,marketing_consent,starts_at,created_at')
      .eq('creator_id', userId)
      .order('created_at', { ascending: false })
      .limit(1000)
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(`Could not load webinar registrations: ${readError.message}`);
        else setRegistrations(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load webinar registrations: ${requestError.message}`);
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  const counts = registrations.reduce((result, registration) => {
    result.set(registration.block_id, (result.get(registration.block_id) || 0) + 1);
    return result;
  }, new Map());
  const rows = registrations.map((registration) => ({
    ...registration,
    webinar_title: webinarById.get(registration.block_id)?.title || 'Removed webinar',
  }));

  function exportRegistrations() {
    const file = new Blob([formatWebinarRegistrationsCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const fileUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = 'fanatic-webinar-registrations.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(fileUrl), 0);
  }

  return <section className="management-page webinars-page">
    <div className="management-heading"><div><h2>Webinars</h2><p>Manage free sessions and see who registered.</p></div><div className="management-actions"><button className="ghost" type="button" onClick={exportRegistrations} disabled={loading || rows.length === 0}>Export CSV</button><button className="publish" type="button" onClick={onAddWebinar}>Add webinar</button></div></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {webinars.length === 0 ? <div className="management-empty"><p>No webinars set up.</p><span>Add a webinar block to publish a free registration page.</span><button className="small-action" type="button" onClick={onAddWebinar}>Create webinar</button></div> : <div className="webinar-summary-list">{webinars.map((webinar) => {
      const count = counts.get(webinar.id) || 0;
      const time = Date.parse(webinar.startsAt || '');
      let dateLabel = 'Add a start time in the storefront editor';
      if (Number.isFinite(time)) {
        try {
          dateLabel = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: webinar.timezone }).format(new Date(time));
        } catch {
          dateLabel = 'The webinar timezone is invalid';
        }
      }
      return <article className="webinar-summary" key={webinar.id}>
        <div><span className={`landing-page-status ${webinar.active ? 'is-published' : ''}`}>{webinar.active ? 'Visible on storefront' : 'Hidden'}</span><h3>{webinar.title}</h3><p>{dateLabel} · {webinar.timezone || 'Timezone not set'}</p></div>
        <div className="webinar-capacity"><strong>{count} / {webinar.capacity || 50}</strong><span>registrations</span></div>
      </article>;
    })}</div>}
    <section className="webinar-registrations">
      <div className="dashboard-section-heading"><div><h3>Recent registrations</h3><p>Registration details are visible only to you.</p></div></div>
      {loading ? <div className="management-loading">Loading webinar registrations…</div> : error ? <p className="management-empty">Registration data is unavailable.</p> : rows.length === 0 ? <div className="management-empty"><p>No registrations yet.</p><span>Registrations will appear here after someone signs up.</span></div> : <div className="appointment-list">{rows.map((registration) => <article className="appointment-row" key={registration.id}>
        <div className="appointment-date">{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(registration.starts_at))}</div>
        <div className="appointment-person"><b>{registration.customer_name}</b><a href={`mailto:${encodeURIComponent(registration.customer_email)}`}>{registration.customer_email}</a><p>{registration.webinar_title}</p></div>
        <div className="appointment-actions"><span>{registration.marketing_consent ? 'Updates opted in' : 'No email consent'}</span><time dateTime={registration.created_at}>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(registration.created_at))}</time></div>
      </article>)}</div>}
    </section>
  </section>;
}

function LandingPagesView({ supabase, userId, handle, storefrontPublished }) {
  const [pages, setPages] = useState([]);
  const [editing, setEditing] = useState(null);
  const [preview, setPreview] = useState('Desktop');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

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
        if (readError) setError(`Could not load landing pages: ${readError.message}`);
        else setPages(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load landing pages: ${requestError.message}`);
        setLoading(false);
      });
    return () => { active = false; };
  }, [supabase, userId]);

  function startNewPage() {
    setError('');
    setNotice('');
    setEditing({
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
      for (const key of ['avatarUrl', 'heroImage']) {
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
    const slug = slugify(editing.slug || editing.title);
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
      published_at: nextPublished ? new Date().toISOString() : null,
    };

    try {
      const { data, error: saveError } = editing.id
        ? await supabase.from('creator_landing_pages').update(values).eq('id', editing.id).eq('creator_id', userId).select().single()
        : await supabase.from('creator_landing_pages').insert(values).select().single();
      if (saveError) {
        setError(saveError.code === '23505'
          ? 'You already have a landing page with that address.'
          : `Could not save this landing page: ${saveError.message}`);
      } else {
        setEditing(data);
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
    if (!window.confirm(`Delete “${page.title}”? This cannot be undone.`)) return;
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
    <div className="management-heading"><div><h2>Landing pages</h2><p>Create focused pages for a campaign, class, or resource.</p></div><button className="publish" type="button" onClick={startNewPage}>Create landing page</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {loading ? <div className="management-loading">Loading your landing pages…</div> : editing ? <>
      <div className="landing-page-editor">
        <div className="landing-page-form">
          <div className="editor-panel-heading"><div><h3>{editing.id ? 'Edit landing page' : 'New landing page'}</h3><span>Build a focused page with its own address.</span></div><button className="small-action" type="button" onClick={() => setEditing(null)}>Back to pages</button></div>
          <label>Page title<input maxLength={100} value={editing.title} onChange={(event) => setEditing((current) => ({ ...current, title: event.target.value, slug: current.id ? current.slug : slugify(event.target.value) }))} /></label>
          <label>Page address<div className="settings-handle"><span>fanatic.page/p/{handle}/</span><input maxLength={50} value={editing.slug} onChange={(event) => setEditing((current) => ({ ...current, slug: slugify(event.target.value) }))} /></div></label>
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
        <DesignEditor design={editing.design} supabase={supabase} userId={userId} preview={preview} onPreviewChange={setPreview} onChange={updateDesign} onPreset={(preset) => updateDesign(preset)} onTemplate={(template) => updateDesign({ ...template, template: template.id })} />
      </div>
    </> : pages.length === 0 ? <div className="management-empty"><p>No landing pages yet.</p><span>Create a page for a specific offer, webinar, or free resource.</span><button className="small-action" type="button" onClick={startNewPage}>Create landing page</button></div> : <div className="landing-page-list">{pages.map((page) => <article className="landing-page-row" key={page.id}>
      <div><span className={`landing-page-status ${page.published ? 'is-published' : ''}`}>{page.published ? 'Published' : 'Draft'}</span><h3>{page.title}</h3><p>fanatic.page/p/{handle}/{page.slug}</p></div>
      <div className="landing-page-actions"><button className="small-action" type="button" onClick={() => { setError(''); setNotice(''); setEditing({ ...page, design: normalizeDesign(page.design) }); }}>Edit</button>{page.published && <a className="small-action" href={`/p/${handle}/${page.slug}`} target="_blank" rel="noreferrer">View</a>}<button className="remove-link" type="button" disabled={busy} onClick={() => removePage(page)}>Delete</button></div>
    </article>)}</div>}
  </section>;
}

function InsightsView({ supabase, userId, blocks, socialLinks }) {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState([]);
  const [bookingCount, setBookingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setRows([]);
    setBookingCount(0);
    Promise.all([
      supabase.from('creator_storefront_analytics')
        .select('event_type,block_id,event_date,event_count,source')
        .eq('creator_id', userId)
        .gte('event_date', new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10))
        .order('event_date', { ascending: true }),
      supabase.rpc('get_creator_booking_count', { p_days: days }),
    ]).then(([analyticsResult, bookingResult]) => {
      if (!active) return;
      if (analyticsResult.error) setError(`Could not load page insights: ${analyticsResult.error.message}`);
      else if (bookingResult.error) setError(`Could not load booking insights: ${bookingResult.error.message}`);
      else {
        setRows(Array.isArray(analyticsResult.data) ? analyticsResult.data : []);
        setBookingCount(Number(bookingResult.data) || 0);
      }
      setLoading(false);
    }).catch((requestError) => {
      if (!active) return;
      setError(`Could not load insights: ${requestError.message}`);
      setLoading(false);
    });
    return () => { active = false; };
  }, [days, supabase, userId]);

  const summary = useMemo(() => summarizeStorefrontAnalytics(rows, days), [rows, days]);
  const chartDays = summary.daily.slice(-14);
  const maxDailyViews = Math.max(1, ...chartDays.map((day) => day.pageViews));
  const contentById = new Map(blocks.map((block) => [block.id, block]));
  const socialById = new Map(socialLinks.map((link) => [link.id, link]));
  const bookingRate = summary.pageViews ? ((bookingCount / summary.pageViews) * 100).toFixed(1) : '0.0';

  return <section className="insights-page">
    <div className="management-heading"><div><h2>Insights</h2><p>See how people find and use your published page.</p></div><label className="insight-range">Date range<select value={days} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></label></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    <div className="insight-metrics">
      <article className="insight-metric"><span>Page views</span><strong>{loading ? '…' : error ? 'N/A' : summary.pageViews.toLocaleString()}</strong><small>Total page loads</small></article>
      <article className="insight-metric"><span>Landing page views</span><strong>{loading ? '…' : error ? 'N/A' : summary.landingPageViews.toLocaleString()}</strong><small>Standalone campaign pages</small></article>
      <article className="insight-metric"><span>Content clicks</span><strong>{loading ? '…' : error ? 'N/A' : summary.contentClicks.toLocaleString()}</strong><small>Links and booking actions</small></article>
      <article className="insight-metric"><span>Social clicks</span><strong>{loading ? '…' : error ? 'N/A' : summary.socialClicks.toLocaleString()}</strong><small>Profile links opened</small></article>
      <article className="insight-metric"><span>Confirmed bookings</span><strong>{loading ? '…' : error ? 'N/A' : bookingCount.toLocaleString()}</strong><small>{error ? 'Data unavailable' : `${bookingRate}% of page views`}</small></article>
      <article className="insight-metric"><span>Lead signups</span><strong>{loading ? '…' : error ? 'N/A' : summary.leadSubmissions.toLocaleString()}</strong><small>Free download requests</small></article>
      <article className="insight-metric"><span>Downloads</span><strong>{loading ? '…' : error ? 'N/A' : summary.downloads.toLocaleString()}</strong><small>Files delivered</small></article>
      <article className="insight-metric"><span>Webinar registrations</span><strong>{loading ? '…' : error ? 'N/A' : summary.webinarRegistrations.toLocaleString()}</strong><small>Free sessions</small></article>
    </div>
    <section className="insight-panel">
      <div className="dashboard-section-heading"><div><h3>Page activity</h3><p>Daily page views over the last 14 days.</p></div></div>
      {loading ? <div className="management-loading">Loading page activity…</div> : error ? <p className="management-empty">Page activity could not be loaded.</p> : <ol className="insight-chart" style={{ gridTemplateColumns: `repeat(${chartDays.length}, minmax(0, 1fr))` }} aria-label="Daily page views">
        {chartDays.map((day) => <li key={day.date} title={`${day.pageViews} views, ${day.clicks} clicks`}>
          <div className="insight-bar-wrap"><span style={{ height: `${Math.max(3, (day.pageViews / maxDailyViews) * 100)}%` }} /></div>
          <b>{day.pageViews}</b>
          <time dateTime={day.date}>{new Intl.DateTimeFormat('en', { month: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day.date}T00:00:00Z`))}</time>
        </li>)}
      </ol>}
    </section>
    <section className="insight-breakdowns">
      <div className="insight-panel"><h3>Most-clicked content</h3>{error ? <p className="management-empty">Content click data is unavailable.</p> : summary.contentRanks.length === 0 ? <p className="management-empty">Clicks will appear when visitors open a content link or booking.</p> : <ol className="insight-rank-list">{summary.contentRanks.slice(0, 5).map((item) => <li key={item.id}><span>{contentById.get(item.id)?.title || 'Removed content'}</span><b>{item.count}</b></li>)}</ol>}</div>
      <div className="insight-panel"><h3>Social links</h3>{error ? <p className="management-empty">Social click data is unavailable.</p> : summary.socialRanks.length === 0 ? <p className="management-empty">Clicks will appear when visitors open a social profile.</p> : <ol className="insight-rank-list">{summary.socialRanks.slice(0, 5).map((item) => <li key={item.id}><span>{socialById.get(item.id)?.platform || 'Removed social link'}</span><b>{item.count}</b></li>)}</ol>}</div>
      <div className="insight-panel"><h3>Traffic sources</h3>{error ? <p className="management-empty">Traffic source data is unavailable.</p> : summary.sourceRanks.length === 0 ? <p className="management-empty">Traffic sources will appear as people visit your pages.</p> : <ol className="insight-rank-list">{summary.sourceRanks.slice(0, 5).map((item) => <li key={item.id}><span>{item.id}</span><b>{item.count}</b></li>)}</ol>}</div>
      <div className="insight-panel"><h3>Landing page actions</h3>{error ? <p className="management-empty">Landing page activity is unavailable.</p> : summary.landingPageRanks.length === 0 ? <p className="management-empty">CTA clicks will appear when visitors use your landing pages.</p> : <ol className="insight-rank-list">{summary.landingPageRanks.slice(0, 5).map((item) => <li key={item.id}><span>/{item.id}</span><b>{item.count}</b></li>)}</ol>}</div>
    </section>
    <p className="insight-privacy-note">Views count page loads, not unique visitors. Fanatic stores daily totals and traffic source labels only, without visitor names or IP addresses.</p>
  </section>;
}

function SettingsView({ profile, email, busy, error, notice, onSave, onUpdateEmail, onUpdatePassword }) {
  const [displayName, setDisplayName] = useState(profile.display_name || '');
  const [handle, setHandle] = useState(profile.handle || '');
  const [bio, setBio] = useState(profile.bio || '');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accountError, setAccountError] = useState('');
  const [accountNotice, setAccountNotice] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);

  useEffect(() => {
    setDisplayName(profile.display_name || '');
    setHandle(profile.handle || '');
    setBio(profile.bio || '');
  }, [profile]);

  async function submitEmail(event) {
    event.preventDefault();
    setAccountBusy(true);
    setAccountError('');
    setAccountNotice('');
    try {
      await onUpdateEmail(newEmail.trim());
      setNewEmail('');
      setAccountNotice('Check your inbox to confirm the new email address. Your current email stays active until you confirm.');
    } catch (requestError) {
      setAccountError(`Could not update your email: ${requestError.message}`);
    } finally {
      setAccountBusy(false);
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    setAccountError('');
    setAccountNotice('');
    if (newPassword.length < 8) {
      setAccountError('Use a password with at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setAccountError('The passwords do not match.');
      return;
    }

    setAccountBusy(true);
    try {
      await onUpdatePassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setAccountNotice('Your password has been updated.');
    } catch (requestError) {
      setAccountError(`Could not update your password: ${requestError.message}`);
    } finally {
      setAccountBusy(false);
    }
  }

  return <section className="settings-page">
    <div className="management-heading"><div><h2>Settings</h2><p>Manage your public page and sign-in details.</p></div></div>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Public page</h3><p>These details appear on your creator page.</p></div>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); onSave({ displayName, handle, bio }); }}>
        <label>Creator name<input required maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label>
        <label>Page address<div className="settings-handle"><span>fanatic.page/s/</span><input required minLength={3} maxLength={30} value={handle} onChange={(event) => setHandle(event.target.value)} /></div></label>
        <p className="settings-help">Your old page addresses will continue forwarding if you change this address.</p>
        <label>Short description<textarea rows="3" maxLength={300} value={bio} onChange={(event) => setBio(event.target.value)} /></label>
        <div className="settings-actions"><button className="publish" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save page details'}</button>{profile.published && <a className="text-button" href={`/s/${profile.published_handle || profile.handle}`} target="_blank" rel="noreferrer">Open published page ↗</a>}</div>
        {error && <p className="settings-error" role="alert">{error}</p>}
        {notice && <p className="settings-notice" role="status">{notice}</p>}
      </form>
    </section>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Email address</h3><p>Changing your email requires confirmation from your inbox.</p></div>
      <form className="settings-form" onSubmit={submitEmail}>
        <label>Current email<input type="email" value={email} readOnly /></label>
        <label>New email<input type="email" autoComplete="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label>
        <button className="ghost" type="submit" disabled={accountBusy || !newEmail.trim()}>{accountBusy ? 'Updating…' : 'Change email'}</button>
      </form>
    </section>
    <section className="settings-panel">
      <div className="settings-panel-heading"><h3>Password</h3><p>Use at least 8 characters. You can also request a reset link from the sign-in screen.</p></div>
      <form className="settings-form" onSubmit={submitPassword}>
        <label>New password<input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
        <label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>
        <button className="ghost" type="submit" disabled={accountBusy || !newPassword || !confirmPassword}>{accountBusy ? 'Updating…' : 'Update password'}</button>
      </form>
    </section>
    {accountError && <p className="settings-error" role="alert">{accountError}</p>}
    {accountNotice && <p className="settings-notice" role="status">{accountNotice}</p>}
  </section>;
}

function AppointmentsView({ appointments, loading, error, actionId, onCancel, onAddBooking }) {
  const now = Date.now();
  const upcoming = appointments
    .filter((item) => item.status === 'confirmed' && new Date(item.starts_at).getTime() >= now)
    .sort((left, right) => new Date(left.starts_at) - new Date(right.starts_at));
  const history = appointments
    .filter((item) => !upcoming.includes(item))
    .sort((left, right) => new Date(right.created_at) - new Date(left.created_at));
  const formatRange = (appointment) => {
    const formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone: appointment.timezone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${formatter.format(new Date(appointment.starts_at))} (${appointment.timezone})`;
  };

  return <section className="management-page">
    <div className="management-heading"><div><h2>Appointments</h2><p>Review and manage calls booked from your published page.</p></div><button className="publish" onClick={onAddBooking}>Set up a calendar</button></div>
    {error && <p className="management-error" role="alert">{error}</p>}
    {loading ? <div className="management-loading">Loading your appointments…</div> : <>
      <div className="appointment-group"><h3>Upcoming <span>{upcoming.length}</span></h3>
        {upcoming.length === 0 ? <div className="management-empty"><p>No upcoming appointments.</p><span>Add a calendar invite block to start accepting bookings.</span></div> : <div className="appointment-list">{upcoming.map((appointment) => <article className="appointment-row" key={appointment.id}>
          <div className="appointment-date">{formatRange(appointment)}</div>
          <div className="appointment-person"><b>{appointment.customer_name}</b><a href={`mailto:${encodeURIComponent(appointment.customer_email)}`}>{appointment.customer_email}</a>{appointment.customer_note && <p>{appointment.customer_note}</p>}</div>
          <div className="appointment-actions"><strong>{appointment.title}</strong><button className="small-action" disabled={actionId === appointment.id} onClick={() => onCancel(appointment.id)}>{actionId === appointment.id ? 'Cancelling…' : 'Cancel booking'}</button></div>
        </article>)}</div>}
      </div>
      {history.length > 0 && <div className="appointment-group"><h3>Past and cancelled <span>{history.length}</span></h3><div className="appointment-list">{history.map((appointment) => <article className="appointment-row historical" key={appointment.id}>
        <div className="appointment-date">{formatRange(appointment)}</div>
        <div className="appointment-person"><b>{appointment.customer_name}</b><a href={`mailto:${encodeURIComponent(appointment.customer_email)}`}>{appointment.customer_email}</a></div>
        <strong className="appointment-status">{appointment.status === 'cancelled' ? 'Cancelled' : 'Completed'}</strong>
      </article>)}</div></div>}
    </>}
  </section>;
}

function IncomeView({ blocks }) {
  const paidOffers = blocks.filter((block) => block.active && block.access === 'paid');
  return <section className="management-page income-page">
    <div className="management-heading"><div><h2>Income</h2><p>Paid offers are listed here. Fanatic does not yet process payments or record revenue.</p></div></div>
    <div className="income-status"><div><span>Payment provider</span><strong>Not connected</strong></div><p>Connect an external checkout in each paid offer. Customers complete payment and access with that provider.</p></div>
    <div className="appointment-group"><h3>Your paid offers <span>{paidOffers.length}</span></h3>
      {paidOffers.length === 0 ? <div className="management-empty"><p>No paid offers yet.</p><span>Mark a podcast, video, course, product, or link as paid in your storefront editor.</span></div> : <div className="paid-offer-list">{paidOffers.map((block) => <article className="paid-offer-row" key={block.id}>
        <div><span>{block.label}</span><b>{block.title}</b><small>{block.copy}</small></div>
        <strong>{block.price ? `₹${block.price}` : 'Price not set'}</strong>
        <span className="offer-status">External checkout</span>
      </article>)}</div>}
    </div>
    <p className="income-footnote">Revenue totals, payment verification, and payouts will appear only after a payment provider is integrated.</p>
  </section>;
}

function SetupScreen() {
  return <main className="setup-screen"><section className="setup-card"><div className="wordmark auth-wordmark">fanatic<span>°</span></div><span className="eyebrow">BACKEND SETUP REQUIRED</span><h1>Connect your studio.</h1><p>Fanatic uses Supabase for secure accounts and storefront storage. Add the project URL and public anon key to your environment to continue.</p><pre>{supabaseConfigError}</pre><p className="setup-footnote">Run all migrations in order, including the appointments and creator media migrations, in the Supabase SQL editor.</p></section></main>;
}
