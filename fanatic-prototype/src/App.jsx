import { lazy, Suspense, useMemo } from 'react';
import { isSupabaseConfigured } from './config.js';
import { createPublicClient } from './public-api.js';
import { SetupScreen } from './storefront-view.jsx';
import { ErrorBoundary, LoadingScreen } from './ui.jsx';
import { readCustomDomainHandle, resolveDomainRoute } from './routes.js';

// Public pages and the creator studio are separate chunks: visitors never download the editor.
const CreatorStudio = lazy(() => import('./studio.jsx').then((module) => ({ default: module.CreatorStudio })));
const TemplateGalleryQA = lazy(() => import('./studio.jsx').then((module) => ({ default: module.TemplateGalleryQA })));
const publicChunk = () => import('./public.jsx');
const PublicStorefront = lazy(() => publicChunk().then((module) => ({ default: module.PublicStorefront })));
const PublicLandingPage = lazy(() => publicChunk().then((module) => ({ default: module.PublicLandingPage })));
const ManagePage = lazy(() => publicChunk().then((module) => ({ default: module.ManagePage })));
const MediaKitPage = lazy(() => import('./media-kit.jsx').then((module) => ({ default: module.MediaKitPage })));
const MemberPage = lazy(() => import('./membership-public.jsx').then((module) => ({ default: module.MemberPage })));
const PolicyPage = lazy(() => publicChunk().then((module) => ({ default: module.PolicyPage })));
const UnsubscribePage = lazy(() => import('./unsubscribe.jsx').then((module) => ({ default: module.UnsubscribePage })));
const NotFoundPage = lazy(() => publicChunk().then((module) => ({ default: module.NotFoundPage })));


function AppRoutes() {
  const publicClient = useMemo(() => createPublicClient(), []);
  const route = resolveDomainRoute(window.location.pathname, readCustomDomainHandle());
  if (import.meta.env.DEV && window.location.search.includes('template-gallery-qa')) return <TemplateGalleryQA />;
  if (route.name === 'policy') return <PolicyPage kind={route.kind} />;
  if (route.name === 'not-found') return <NotFoundPage />;
  if (!isSupabaseConfigured) return <SetupScreen />;
  if (route.name === 'storefront') return <PublicStorefront supabase={publicClient} handle={route.handle} />;
  if (route.name === 'landing') return <PublicLandingPage supabase={publicClient} handle={route.handle} slug={route.slug} />;
  if (route.name === 'manage') return <ManagePage supabase={publicClient} token={route.token} />;
  if (route.name === 'media-kit') return <MediaKitPage supabase={publicClient} handle={route.handle} />;
  if (route.name === 'unsubscribe') return <UnsubscribePage supabase={publicClient} token={route.token} />;
  if (route.name === 'membership') return <MemberPage supabase={publicClient} token={route.token} />;
  return <CreatorStudio />;
}

export function App() {
  return <ErrorBoundary>
    <Suspense fallback={<LoadingScreen />}>
      <AppRoutes />
    </Suspense>
  </ErrorBoundary>;
}
