import { Home, Users, PhoneCall, BrainCircuit, User } from 'lucide-react';
import { Screen } from '../types';

interface BottomNavProps {
  activeScreen: Screen;
  setScreen: (screen: Screen) => void;
}

export default function BottomNav({ activeScreen, setScreen }: BottomNavProps) {
  if (activeScreen === 'sos') return null;

  const navItems: Array<{ id: Screen; label: string; icon: typeof Home; isAchyuta?: boolean }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'circle', label: 'Circle', icon: Users },
    { id: 'resources', label: 'Help', icon: PhoneCall },
    { id: 'assistant', label: 'Achyuta', icon: BrainCircuit, isAchyuta: true },
    { id: 'account', label: 'Profile', icon: User },
  ];

  return (
    <nav
      aria-label="Primary navigation"
      className="fixed bottom-3 left-1/2 -translate-x-1/2 w-[calc(100%-24px)] max-w-[540px] z-50 min-h-[66px] glass-obsidian border rounded-2xl shadow-[0_14px_40px_rgba(0,0,0,0.65)] flex justify-around items-center px-2 py-1.5"
    >
      {navItems.map((item) => {
        const isActive = activeScreen === item.id;
        const Icon = item.icon;

        if (item.isAchyuta) {
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setScreen(item.id)}
              aria-current={isActive ? 'page' : undefined}
              aria-label="Achyuta AI assistant"
              className={`flex flex-col items-center justify-center px-3.5 py-1.5 rounded-xl transition-all duration-200 cursor-pointer min-w-[68px] min-h-[50px] border ${
                isActive
                  ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200 shadow-inner'
                  : 'bg-[#131a2a]/60 border-slate-700/50 text-slate-300 hover:text-indigo-200 hover:border-indigo-400/35'
              }`}
            >
              <div className="relative">
                <Icon className={`w-4.5 h-4.5 mb-0.5 ${isActive ? 'stroke-[2.2]' : 'stroke-[1.8]'}`} />
                <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-indigo-400" />
              </div>
              <span className="text-[10px] font-bold tracking-wide uppercase">
                {item.label}
              </span>
            </button>
          );
        }

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => setScreen(item.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center px-2.5 py-1.5 rounded-xl transition-all duration-200 cursor-pointer min-w-[56px] min-h-[50px] ${
              isActive
                ? 'text-indigo-300 bg-indigo-500/10'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {isActive && (
              <span className="absolute top-1 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-indigo-400" />
            )}
            <Icon className={`w-4.5 h-4.5 mb-0.5 mt-0.5 ${isActive ? 'stroke-[2.2]' : 'stroke-[1.8]'}`} />
            <span className={`text-[10px] tracking-wide uppercase ${isActive ? 'font-bold' : 'font-semibold'}`}>
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
