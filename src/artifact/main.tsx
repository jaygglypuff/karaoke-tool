/** The artifact version of the studio: the same screens, with the browser doing the server's work. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, Route, Routes } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { AudioLines, CirclePlus, Clapperboard, FolderOpen, House, LayoutTemplate, Menu, Settings as Cog } from 'lucide-react';
import '../web/fonts.ts';
import './artifact.css';
import { FONTS } from '../shared/design.ts';
import { STATUS_LABEL, STATUS_PROGRESS } from '../shared/types.ts';
import { client, drafts, installPlatform, useApi, useLive } from '../web/api.ts';
import { fetchLater, Guard, Loading, page } from '../web/page.tsx';
import { Projects } from '../web/pages/projects.tsx';
import { More, Shell, type NavItem } from '../web/shell.tsx';
import { letters } from '../web/stage.tsx';
import { Empty, Toasts, usePhone } from '../web/ui.tsx';
import { startAccount } from './cloud.ts';
import { engine, lib } from './media.ts';
import { startWorker } from './jobs.ts';
import { Fleeting, Home, NewSong, Preferences } from './pages.tsx';
import { NameRouter } from './router.tsx';
import { open } from './store.ts';
import { createStudio } from './studio.ts';
const Project = page(() => import('../web/pages/project.tsx').then((m) => m.Project)), Templates = page(() => import('../web/pages/design.tsx').then((m) => m.Templates)), Library = page(() => import('../web/pages/deliver.tsx').then((m) => m.Library));

const NAV: NavItem[][] = [[['/', 'Home', House], ['/create', 'New song', CirclePlus]], [['/projects', 'My songs', FolderOpen], ['/studio', 'Karaoke videos', Clapperboard], ['/library', 'Audio library', AudioLines], ['/templates', 'Templates', LayoutTemplate]], [['/settings', 'Settings and backup', Cog]]];
const DOCK: NavItem[] = [['/', 'Home', House], ['/projects', 'Songs', FolderOpen], ['/create', 'New song', CirclePlus], ['/studio', 'Videos', Clapperboard], ['/more', 'More', Menu]], ICON = new URL('../web/public/icon.svg', import.meta.url).href;
function Inside() { const me = useApi('/api/me').data, st = useApi('/api/status').data, phone = usePhone(); useLive(true); return !me || !st ? <Loading /> : <>{!st.lasting && <Fleeting />}<Shell phone={phone} nav={NAV} dock={DOCK} icon={ICON} /></>; }

async function start(kept: { drafts?: [string, unknown][] } | null) {
  for (const [k, v] of kept?.drafts ?? []) drafts.set(k, v); Object.assign(STATUS_LABEL, { awaiting_cover: 'Ready for ACE Music', elsewhere: 'On another device' }); Object.assign(STATUS_PROGRESS, { elsewhere: 0 });
  await open(); installPlatform(createStudio(engine));
  createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><NameRouter><Guard><Routes><Route element={<Inside />}>
    <Route index element={<Home />} /><Route path="create" element={<NewSong />} /><Route path="projects" element={<Projects />} /><Route path="projects/:id" element={<Project />} /><Route path="studio" element={<Projects video />} /><Route path="library" element={<Library />} /><Route path="templates" element={<Templates />} /><Route path="settings" element={<Preferences />} /><Route path="more" element={<More nav={NAV} dock={DOCK} />} /><Route path="*" element={<Empty page title="There is no page here" action={<Link className="btn plain" to="/">Go to the start</Link>} />} />
  </Route></Routes></Guard><Toasts /></NameRouter></QueryClientProvider></StrictMode>);
  fetchLater(lib); for (const f of FONTS) fetchLater(async () => letters(f, 700, '')); startWorker(engine); startAccount();
}
/** When a newer version of this page loads, Claude's app hands over what was typed but not saved. */
const hot = (window as { claude?: { hot?: { snapshot?(f: () => object): void; ready?(f: typeof start): void; data?: Parameters<typeof start>[0] } } }).claude?.hot;
hot?.snapshot?.(() => ({ drafts: [...drafts] }));
if (hot?.ready) hot.ready(start); else void start(hot?.data ?? null);
