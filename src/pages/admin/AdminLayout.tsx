import { NavLink, Outlet } from 'react-router-dom';

const TABS: [string, string][] = [
  ['activity', 'Activity'],
  ['players', 'Players'],
  ['codes', 'Invite codes'],
  ['requests', 'Requests'],
  ['games', 'Games'],
  ['slots', 'Sessions'],
  ['playtest', 'Card Clash'],
  ['prototypes', 'Prototypes'],
  ['settings', 'Settings'],
];

export default function AdminLayout() {
  return (
    <div>
      <p className="kicker mb-2">Admin</p>
      <nav aria-label="Admin sections" className="mb-8 border-b border-line">
        <ul className="-ml-3 flex flex-wrap gap-x-1">
          {TABS.map(([path, label]) => (
            <li key={path}>
              <NavLink
                to={`/admin/${path}`}
                className={({ isActive }) =>
                  `block border-b-2 px-3 py-3 font-display text-xs uppercase tracking-widest no-underline ${
                    isActive ? 'border-red text-red-text' : 'border-transparent text-fg hover:text-red-text'
                  }`
                }
              >
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </div>
  );
}
