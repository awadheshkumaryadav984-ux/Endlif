import { Shield, Bell, ArrowLeft } from 'lucide-react';
import ThreeDAvatar, { AvatarConfig } from './ThreeDAvatar';

interface HeaderProps {
  title?: string;
  onBack?: () => void;
  showBack?: boolean;
  onProfileClick?: () => void;
  onNotificationsClick?: () => void;
  unreadNotificationsCount?: number;
  profileName?: string;
  profileGender?: string;
  avatar?: AvatarConfig;
  isDark?: boolean;
}

export default function Header({
  title = 'Endlif',
  onBack,
  showBack = false,
  onProfileClick,
  onNotificationsClick,
  unreadNotificationsCount = 0,
  profileName = 'User',
  avatar,
}: HeaderProps) {
  const getInitials = (nameStr: string) => {
    if (!nameStr) return 'U';
    const parts = nameStr.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  return (
    <header className="fixed top-0 left-0 right-0 z-50 glass-obsidian border-b transition-colors">
      <div className="max-w-[600px] mx-auto flex items-center justify-between px-4 sm:px-6 h-16">
        {showBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Go back"
            className="flex items-center justify-center w-9 h-9 rounded-full bg-[#131a2a] text-slate-200 border border-slate-700/80 hover:bg-[#1a2337] active:scale-95 transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        ) : (
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-indigo-500/15 border border-indigo-400/35">
              <Shield className="w-4.5 h-4.5 text-indigo-400" />
            </div>
            <h1 className="text-lg font-black tracking-tight text-slate-50">{title}</h1>
          </div>
        )}

        {showBack && title && (
          <h1 className="font-bold text-xs uppercase tracking-widest text-slate-100">{title}</h1>
        )}

        <div className="flex items-center gap-2.5">
          {onNotificationsClick && (
            <button
              type="button"
              onClick={onNotificationsClick}
              aria-label={`Notifications${unreadNotificationsCount > 0 ? `, ${unreadNotificationsCount} unread` : ''}`}
              className="relative w-9 h-9 rounded-full flex items-center justify-center bg-[#131a2a] border border-slate-700/80 text-slate-200 hover:bg-[#1a2337] active:scale-95 transition-all cursor-pointer"
              title="Notifications & Push Settings"
            >
              <Bell className="w-4 h-4" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center border-2 border-[#07090f]">
                  {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onProfileClick}
            aria-label="Open safety profile"
            className="flex items-center gap-2 group cursor-pointer rounded-full focus-visible:outline-indigo-400"
            title="Safety Profile"
          >
            <span className="hidden sm:inline text-xs font-semibold text-slate-300 group-hover:text-indigo-300 transition-colors max-w-[110px] truncate">
              {profileName}
            </span>
            {avatar ? (
              <div className="w-9 h-9 flex items-center justify-center rounded-full overflow-hidden border border-indigo-400/40 transition-transform group-hover:scale-105 active:scale-95 bg-[#131a2a]">
                <ThreeDAvatar config={avatar} size="sm" interactive={false} />
              </div>
            ) : (
              <div className="w-9 h-9 rounded-full border border-indigo-400/50 bg-indigo-950 text-indigo-100 flex items-center justify-center text-[11px] font-black uppercase tracking-tight transition-all group-hover:scale-105 active:scale-95">
                {getInitials(profileName)}
              </div>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
