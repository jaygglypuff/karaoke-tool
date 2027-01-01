import { lazy, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { AudioLines, CirclePlus, Clapperboard, Cloud, FolderOpen, Gauge, House, Layers, LayoutDashboard, LayoutTemplate, Menu, Search, Send, Settings as Cog } from 'lucide-react';
import './fonts.ts';
import { ApiError, client, useApi, useLive } from './api.ts';
import { More, Shell, type NavItem } from './shell.tsx';
import { Button, Empty, Spinner, Toasts, usePhone } from './ui.tsx';
import { Forgot, Reset, SignIn } from './pages/auth.tsx';
import { Authorize, takeNext } from './pages/claude.tsx';
import { Dashboard } from './pages/home.tsx';
import { Create, Discovery } from './pages/create.tsx';
import { Projects } from './pages/projects.tsx';
const Project = lazy(() => import('./pages/project.tsx').then((m) => ({ default: m.Project }))), Templates = lazy(() => import('./pages/design.tsx').then((m) => ({ default: m.Templates }))), Bulk = lazy(() => import('./pages/bulk.tsx').then((m) => ({ default: m.Bulk }))), NewBatch = lazy(() => import('./pages/bulk.tsx').then((m) => ({ default: m.NewBatch }))), Batch = lazy(() => import('./pages/bulk.tsx').then((m) => ({ default: m.Batch }))), Storage = lazy(() => import('./pages/deliver.tsx').then((m) => ({ default: m.Storage }))), Publishing = lazy(() => import('./pages/deliver.tsx').then((m) => ({ default: m.Publishing }))), Library = lazy(() => import('./pages/deliver.tsx').then((m) => ({ default: m.Library }))), SettingsPage = lazy(() => import('./pages/account.tsx').then((m) => ({ default: m.Settings }))), Account = lazy(() => import('./pages/account.tsx').then((m) => ({ default: m.Account }))), Assistant = lazy(() => import('./assistant.tsx').then((m) => ({ default: m.Assistant })));

const NAV: NavItem[][] = [[['/', 'Dashboard', LayoutDashboard], ['/create', 'Create Cover', CirclePlus], ['/discover', 'Song Discovery', Search], ['/bulk', 'Bulk Production', Layers]], [['/projects', 'My Projects', FolderOpen], ['/studio', 'Karaoke Video Studio', Clapperboard], ['/library', 'Audio Library', AudioLines], ['/templates', 'Templates', LayoutTemplate]], [['/storage', 'Cloud Storage', Cloud], ['/publishing', 'Publishing', Send]], [['/settings', 'Settings', Cog], ['/account', 'Account and Usage', Gauge]]];
const DOCK: NavItem[] = [['/', 'Home', House], ['/projects', 'Projects', FolderOpen], ['/create', 'Create cover', CirclePlus], ['/bulk', 'Queue', Layers], ['/more', 'More', Menu]];
function Inside() { const { data, error, isLoading, refetch } = useApi('/api/me'), phone = usePhone(); useLive(!!data); if (isLoading) return <Spinner />; if (error instanceof ApiError && error.status === 401) return <Navigate to="/login" replace />; const next = data && takeNext(); if (next) return <Navigate to={next} replace />; if (!data) return <Empty title="The studio cannot be reached" action={<Button onClick={() => refetch()}>Try again</Button>}>{(error as Error | null)?.message}</Empty>; return <Shell phone={phone} nav={NAV} dock={DOCK} icon="/icon.svg" Assistant={Assistant} />; }

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><BrowserRouter><Routes>
  <Route path="/login" element={<SignIn />} /><Route path="/register" element={<SignIn create />} /><Route path="/forgot" element={<Forgot />} /><Route path="/reset" element={<Reset />} /><Route path="/authorize" element={<Authorize />} />
  <Route element={<Inside />}><Route index element={<Dashboard />} /><Route path="create" element={<Create />} /><Route path="discover" element={<Discovery />} /><Route path="bulk" element={<Bulk />} /><Route path="bulk/new" element={<NewBatch />} /><Route path="bulk/:id" element={<Batch />} /><Route path="projects" element={<Projects />} /><Route path="projects/:id" element={<Project />} /><Route path="studio" element={<Projects video />} /><Route path="library" element={<Library />} /><Route path="templates" element={<Templates />} /><Route path="storage" element={<Storage />} /><Route path="publishing" element={<Publishing />} /><Route path="settings" element={<SettingsPage />} /><Route path="account" element={<Account />} /><Route path="more" element={<More nav={NAV} dock={DOCK} />} /><Route path="*" element={<Empty title="There is no page here" action={<Link className="btn plain" to="/">Go to the dashboard</Link>} />} /></Route>
</Routes><Toasts /></BrowserRouter></QueryClientProvider></StrictMode>);
