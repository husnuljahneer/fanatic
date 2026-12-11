import { useEffect, useMemo, useState } from 'react';
import { createSupabaseClient, supabaseConfigError } from './supabase.js';
import './styles.css';
import './system.css';

const initialBlocks = [
  { id: 'profile', type: 'hero', label: 'Profile', title: 'My Studio', copy: 'Tell visitors what you make and why it matters.', active: true },
];

const slugify = (value) => value.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

function getPublicHandle() {
  const match = window.location.pathname.match(/^\/s\/([a-z0-9-]+)\/?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

export function App() {
  const supabase = useMemo(() => createSupabaseClient(), []);
  const publicHandle = getPublicHandle();

  if (publicHandle) return <PublicStorefront supabase={supabase} handle={publicHandle} />;
  return <CreatorStudio supabase={supabase} />;
}

function CreatorStudio({ supabase }) {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [section, setSection] = useState('Storefront');
  const [blocks, setBlocks] = useState(initialBlocks);
  const [selected, setSelected] = useState('profile');
  const [showAdd, setShowAdd] = useState(false);
  const [offerStep, setOfferStep] = useState('choose');
  const [offer, setOffer] = useState({ title: 'The quiet desk guide', price: '18', description: 'A gentle reset for your workspace.' });
  const [theme, setTheme] = useState('Paper');
  const [preview, setPreview] = useState('Desktop');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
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

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setProfileLoading(Boolean(nextSession?.user));
      setAuthError('');
      setAuthNotice('');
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
          setBlocks(Array.isArray(data.blocks) ? data.blocks : initialBlocks);
          setTheme(data.theme === 'ink' ? 'Ink' : 'Paper');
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
          })
          .select()
          .single();

        if (!active) return;
        if (createError) {
          setError(`Could not create your storefront: ${createError.message}`);
        } else {
          setProfile(created);
          setBlocks(created.blocks);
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

  const updateBlock = (id, patch) => setBlocks((current) => current.map((block) => block.id === id ? { ...block, ...patch } : block));
  const toggleBlock = (id) => setBlocks((current) => current.map((block) => block.id === id ? { ...block, active: !block.active } : block));

  const persistStorefront = async (publishChanges) => {
    if (!profile || !supabase) return;
    setBusy(true);
    setNotice('');
    setError('');
    const publicContent = publishChanges ? {
      published: true,
      published_handle: profile.handle,
      published_display_name: profileBlock?.title?.trim() || 'My Studio',
      published_bio: profileBlock?.copy?.trim() || '',
      published_theme: theme.toLowerCase(),
      published_blocks: blocks,
      published_at: new Date().toISOString(),
    } : {};
    const updates = {
      handle: profile.handle,
      display_name: profileBlock?.title?.trim() || 'My Studio',
      bio: profileBlock?.copy?.trim() || '',
      theme: theme.toLowerCase(),
      blocks,
      ...publicContent,
    };
    try {
      const { data, error: saveError } = await supabase
        .from('creator_storefronts')
        .update(updates)
        .eq('id', session.user.id)
        .select()
        .single();

      if (saveError) {
        setError(`Could not ${publishChanges ? 'publish' : 'save'} your storefront: ${saveError.message}`);
      } else {
        setProfile(data);
        setNotice(publishChanges ? 'Your storefront is live.' : 'Draft saved.');
      }
    } catch (requestError) {
      setError(`Could not ${publishChanges ? 'publish' : 'save'} your storefront: ${requestError.message}`);
    } finally {
      setBusy(false);
    }
  };

  const addBlock = (kind) => {
    const id = `${kind}-${crypto.randomUUID()}`;
    const content = kind === 'course'
      ? { label: 'Course', title: 'Build your visual voice', copy: '$120 · 6 lessons' }
      : kind === 'booking'
        ? { label: 'Booking', title: 'One-on-one session', copy: '$95 · 45 min' }
        : { label: 'Digital product', title: offer.title.trim() || 'A new offer', copy: `$${offer.price || '24'} · Download` };
    const next = { id, type: kind, ...content, active: true };
    setBlocks((current) => [...current, next]);
    setSelected(id);
    setOfferStep('success');
  };

  const closeOffer = () => { setShowAdd(false); setOfferStep('choose'); };

  async function handleAuth(mode, values) {
    if (!supabase) return;
    setAuthBusy(true);
    setAuthError('');
    setAuthNotice('');

    try {
      if (mode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: values.email,
          password: values.password,
          options: { data: { display_name: values.name.trim(), handle: slugify(values.handle) } },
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
    } catch (requestError) {
      setError(`Could not sign out: ${requestError.message}`);
    }
  }

  if (!supabase) return <SetupScreen />;
  if (authLoading) return <div className="screen-loading">Loading your studio…</div>;
  if (!session) return <AuthScreen onSubmit={handleAuth} busy={authBusy} notice={authNotice} error={authError} />;
  if (profileLoading) return <div className="screen-loading">Setting up your studio…</div>;
  if (!profile) return <div className="public-message"><h1>Your studio couldn’t load.</h1><p>{error || 'No storefront profile is available for this account.'}</p><button className="publish" onClick={() => window.location.reload()}>Reload studio</button></div>;

  return <div className={`app-shell theme-${theme.toLowerCase()}`}>
    <aside className="rail">
      <div className="wordmark">fanatic<span>°</span></div>
      <div className="workspace-switch"><span className="portrait">{(profile?.display_name || 'F').slice(0, 1).toUpperCase()}</span><span>{profile?.display_name || 'Your studio'}</span><b>⌄</b></div>
      <nav>{['Home', 'Storefront', 'Products', 'Bookings', 'Customers', 'Insights'].map((item) => <button key={item} className={section === item ? 'nav-item selected' : 'nav-item'} onClick={() => setSection(item)}>{item}</button>)}</nav>
      <div className="rail-bottom"><button className="nav-item" onClick={() => setSection('Settings')}>Settings</button><div className="creator-mini"><span className="portrait small">{(profile?.display_name || 'F').slice(0, 1).toUpperCase()}</span><span><b>{profile?.display_name || 'Creator'}</b><em>{session.user.email}</em></span><button className="sign-out" onClick={handleSignOut}>Sign out</button></div></div>
    </aside>
    <main className="studio">
      <header className="topbar"><div><span className="eyebrow">{section}</span><h1>{section === 'Storefront' ? 'Your storefront' : section}</h1></div><div className="top-actions"><button className="ghost" onClick={() => setPreview(preview === 'Desktop' ? 'Mobile' : 'Desktop')}>{preview} preview</button><button className="ghost" disabled={busy || profileLoading} onClick={() => persistStorefront(false)}>{busy ? 'Saving…' : 'Save draft'}</button><button className="publish" disabled={busy || profileLoading} onClick={() => persistStorefront(true)}>{busy ? 'Publishing…' : published ? 'Publish updates' : 'Publish page'}</button></div></header>
      <section className="workspace">
        <div className="editor-column">
          <div className="editor-heading"><div><h2>Build your page</h2><p>Drag, edit, and make it unmistakably yours.</p></div><button className="text-button" onClick={() => setTheme(theme === 'Paper' ? 'Ink' : 'Paper')}>Switch to {theme === 'Paper' ? 'ink' : 'paper'}</button></div>
          <div className="tabs"><button className="tab active">Content</button><button className="tab" onClick={() => setTheme(theme === 'Paper' ? 'Ink' : 'Paper')}>Design</button><button className="tab">SEO</button></div>
          <div className="blocks">{blocks.map((block, index) => <article key={block.id} className={`block ${selected === block.id ? 'focused' : ''} ${!block.active ? 'inactive' : ''}`} onClick={() => setSelected(block.id)}><span className="block-index">{String(index + 1).padStart(2, '0')}</span><div className={`block-art ${block.type}`}>{block.type === 'hero' ? 'SA' : block.type === 'booking' ? '45' : block.type === 'link' ? '↗' : block.type === 'course' ? '▶' : 'PDF'}</div><div className="block-copy"><span>{block.label}</span><strong>{block.title}</strong><small>{block.copy}</small></div><button className="toggle" disabled={block.type === 'hero'} aria-label={block.type === 'hero' ? 'Profile block is required' : `${block.active ? 'Hide' : 'Show'} ${block.title}`} onClick={(event) => { event.stopPropagation(); toggleBlock(block.id); }}><i className={block.active ? 'on' : ''}></i></button></article>)}</div>
          <button className="add-block" onClick={() => setShowAdd(true)}>+ Add a block</button>
          {selectedBlock && <section className="block-editor"><span className="eyebrow">EDIT {selectedBlock.label.toUpperCase()}</span><label>Title<input maxLength={80} value={selectedBlock.title} onChange={(event) => updateBlock(selectedBlock.id, { title: event.target.value })} /></label><label>Description<input maxLength={300} value={selectedBlock.copy} onChange={(event) => updateBlock(selectedBlock.id, { copy: event.target.value })} /></label></section>}
          {error && <div className="inline-error" role="alert">{error}</div>}
          {notice && <div className="inline-notice" role="status">{notice}{published && <a href={`/s/${profile.handle}`} target="_blank" rel="noreferrer">View storefront ↗</a>}</div>}
        </div>
        <div className="preview-column"><div className="preview-label"><span>LIVE PREVIEW</span><b>fanatic.page/s/{profile?.handle}</b></div><div className={`storefront ${preview.toLowerCase()}`}><div className="store-top"><span className="store-mark">{(profileBlock?.title || 'F').slice(0, 1)}</span><button>···</button></div><div className="store-intro"><div className="store-avatar">{(profileBlock?.title || 'F').slice(0, 1)}</div><h2>{profileBlock?.title}</h2><p>{profileBlock?.copy}</p></div><div className="store-links">{blocks.filter((block) => block.active && block.type !== 'hero').map((block) => <button key={block.id} onClick={() => setSelected(block.id)}><span>{block.type === 'booking' ? '○' : block.type === 'link' ? '↗' : '□'}</span><div><b>{block.title}</b><small>{block.copy}</small></div><em>→</em></button>)}</div><div className="store-footer">Made with <b>fanatic</b></div></div><div className="visits"><div><span>VISITORS THIS WEEK</span><strong>—</strong></div><div className="analytics-placeholder">Analytics will appear after your page goes live.</div></div></div>
      </section>
    </main>
    {showAdd && <div className="modal-backdrop" onClick={closeOffer}><div className="add-modal offer-modal" onClick={(event) => event.stopPropagation()}><button className="close" onClick={closeOffer}>×</button>{offerStep !== 'success' && <div className="stepper"><span className={offerStep === 'choose' ? 'current' : ''}>1 Choose</span><i></i><span className={offerStep === 'details' ? 'current' : ''}>2 Details</span><i></i><span className={offerStep === 'checkout' ? 'current' : ''}>3 Checkout</span></div>}{offerStep === 'choose' && <><span className="eyebrow">GROW YOUR PAGE</span><h2>What are you offering?</h2><p>Start with one simple way for your audience to support your work.</p><div className="offer-list"><button onClick={() => setOfferStep('details')}><b>Digital product</b><span>Sell a guide, template or download</span></button><button onClick={() => addBlock('course')}><b>Course</b><span>Teach your process, lesson by lesson</span></button><button onClick={() => addBlock('booking')}><b>Booking</b><span>Open time for a session or consult</span></button></div></>}{offerStep === 'details' && <><span className="eyebrow">DIGITAL PRODUCT</span><h2>Shape the offer.</h2><p>Keep it clear. You can refine the details anytime.</p><div className="field-grid"><label>Product name<input value={offer.title} onChange={(event) => setOffer({ ...offer, title: event.target.value })}/></label><label>Price <span>USD</span><input value={offer.price} inputMode="decimal" onChange={(event) => setOffer({ ...offer, price: event.target.value })}/></label><label className="wide">Short description<textarea value={offer.description} onChange={(event) => setOffer({ ...offer, description: event.target.value })}/></label></div><div className="upload-row"><span>PDF</span><div><b>Upload delivery file in a future release</b><small>Digital fulfillment is not enabled yet.</small></div></div><div className="modal-actions"><button className="back" onClick={() => setOfferStep('choose')}>Back</button><button className="next" onClick={() => addBlock('product')}>Add to page</button></div></>}{offerStep === 'checkout' && <><span className="eyebrow">CHECKOUT PREVIEW</span><h2>Payments are coming next.</h2><p>Publishing your page is live; payment processing is not connected yet.</p><div className="checkout-card"><div className="checkout-cover">PDF</div><div><small>Digital download</small><b>{offer.title}</b><p>{offer.description}</p></div><strong>${offer.price || '0'}</strong></div><div className="modal-actions"><button className="back" onClick={() => setOfferStep('details')}>Back</button><button className="next" onClick={() => addBlock('product')}>Add to page</button></div></>}{offerStep === 'success' && <div className="success-view"><div className="success-mark">✓</div><span className="eyebrow">BLOCK ADDED</span><h2>It’s on your page.</h2><p>Save your draft or publish your storefront when you’re ready.</p><button className="next" onClick={closeOffer}>Back to storefront</button></div>}</div></div>}
  </div>;
}

function AuthScreen({ onSubmit, busy, notice, error }) {
  const [mode, setMode] = useState('signup');
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [validationError, setValidationError] = useState('');

  const submit = (event) => {
    event.preventDefault();
    setValidationError('');
    if (mode === 'signup' && !name.trim()) return setValidationError('Enter your name to create an account.');
    if (password.length < 8) return setValidationError('Use a password with at least 8 characters.');
    if (mode === 'signup' && !/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(slugify(handle))) {
      return setValidationError('Choose a page address with 3–30 letters, numbers, or hyphens.');
    }
    onSubmit(mode, { name, handle: slugify(handle), email: email.trim(), password });
  };

  return <main className="auth-screen"><section className="auth-card"><div className="wordmark auth-wordmark">fanatic<span>°</span></div><span className="eyebrow">{mode === 'signup' ? 'YOUR CREATOR STUDIO' : 'WELCOME BACK'}</span><h1>{mode === 'signup' ? 'Make room for your work.' : 'Good to see you again.'}</h1><p>{mode === 'signup' ? 'Create your account and start building a home for what you make.' : 'Sign in to pick up where you left off.'}</p><form onSubmit={submit}>{mode === 'signup' && <><label>Your name<input autoComplete="name" maxLength={80} required value={name} onChange={(event) => { setName(event.target.value); if (!handle) setHandle(slugify(event.target.value)); }} /></label><label>Your page address<div className="handle-input"><span>fanatic.page/s/</span><input autoComplete="off" required minLength={3} maxLength={30} value={handle} onChange={(event) => setHandle(slugify(event.target.value))} /></div></label></>}<label>Email address<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label><label>Password<input type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>{(validationError || error) && <div className="auth-error" role="alert">{validationError || error}</div>}{notice && <div className="auth-notice" role="status">{notice}</div>}<button className="publish auth-submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}</button></form><button className="auth-switch" onClick={() => { setMode(mode === 'signup' ? 'signin' : 'signup'); setValidationError(''); }}> {mode === 'signup' ? 'Already have an account? Sign in' : 'New to Fanatic? Create an account'}</button></section></main>;
}

function PublicStorefront({ supabase, handle }) {
  const [store, setStore] = useState(null);
  const [loading, setLoading] = useState(Boolean(supabase));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    let active = true;
    supabase.rpc('get_published_storefront', { p_storefront_handle: handle })
      .then(({ data, error: readError }) => {
        if (!active) return;
        if (readError) setError(`Could not load this storefront: ${readError.message}`);
        else setStore(data?.[0] ?? null);
        setLoading(false);
      })
      .catch((requestError) => {
        if (!active) return;
        setError(`Could not load this storefront: ${requestError.message}`);
        setLoading(false);
      });
    return () => { active = false; };
  }, [handle, supabase]);

  if (loading) return <div className="screen-loading">Loading storefront…</div>;
  if (!supabase) return <SetupScreen />;
  if (error) return <div className="public-message"><h1>Storefront unavailable</h1><p>{error}</p></div>;
  if (!store) return <div className="public-message"><h1>This page isn’t live yet.</h1><p>It may be unpublished or the address may be incorrect.</p><a href="/">Go to Fanatic</a></div>;

  return <main className={`public-page public-${store.theme}`}><div className="public-store"><div className="store-top"><span className="store-mark">{store.display_name.slice(0, 1)}</span><span className="public-handle">@{store.handle}</span></div><div className="store-intro"><div className="store-avatar">{store.display_name.slice(0, 1)}</div><h1>{store.display_name}</h1><p>{store.bio}</p></div><div className="store-links">{(store.blocks || []).filter((block) => block.active && block.type !== 'hero').map((block) => <article className="public-offer" key={block.id}><span>{block.type === 'booking' ? '○' : block.type === 'link' ? '↗' : '□'}</span><div><b>{block.title}</b><small>{block.copy}</small></div></article>)}</div><div className="store-footer">Made with <b>fanatic</b></div></div></main>;
}

function SetupScreen() {
  return <main className="setup-screen"><section className="setup-card"><div className="wordmark auth-wordmark">fanatic<span>°</span></div><span className="eyebrow">BACKEND SETUP REQUIRED</span><h1>Connect your studio.</h1><p>Fanatic uses Supabase for secure accounts and storefront storage. Add the project URL and public anon key to your environment to continue.</p><pre>{supabaseConfigError}</pre><p className="setup-footnote">Then apply <code>supabase/migrations/20261211000000_creator_storefronts.sql</code> to your Supabase project.</p></section></main>;
}
