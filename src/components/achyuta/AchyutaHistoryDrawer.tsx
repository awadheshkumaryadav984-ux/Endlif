import { useEffect } from 'react';
import { X, Plus, Trash2, MessageSquare } from 'lucide-react';
import type { AchyutaConversation } from './types';

interface AchyutaHistoryDrawerProps {
  isOpen: boolean;
  conversations: AchyutaConversation[];
  activeId: string;
  onClose: () => void;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export function AchyutaHistoryDrawer({
  isOpen,
  conversations,
  activeId,
  onClose,
  onSelect,
  onNewChat,
  onDelete,
  onClearAll,
}: AchyutaHistoryDrawerProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="achyuta-history-title"
      className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xs h-full bg-[#0d121d] border-l border-slate-800 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-4 border-b border-slate-800 flex items-center justify-between">
          <h2 id="achyuta-history-title" className="text-sm font-black text-slate-50 uppercase tracking-wider">
            Conversations
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conversation history"
            className="w-8 h-8 rounded-full bg-[#131a2a] hover:bg-[#1a2337] text-slate-300 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 border-b border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="w-full h-10 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" /> New Safety Chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-none">
          {conversations.map((conv) => {
            const isActive = conv.id === activeId;
            return (
              <div
                key={conv.id}
                className={`group flex items-center gap-2 rounded-xl border px-3 py-2.5 transition-colors ${
                  isActive
                    ? 'bg-indigo-500/15 border-indigo-400/40 text-indigo-100'
                    : 'bg-[#131a2a]/60 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelect(conv.id);
                    onClose();
                  }}
                  className="flex-1 min-w-0 text-left flex items-start gap-2 cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0 mt-0.5 text-indigo-400" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">{conv.title}</p>
                    <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                      {new Date(conv.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} • {conv.messages.length} msg
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(conv.id)}
                  aria-label={`Delete conversation ${conv.title}`}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {conversations.length > 0 && (
          <div className="p-3 border-t border-slate-800">
            <button
              type="button"
              onClick={onClearAll}
              className="w-full h-9 rounded-xl bg-slate-900 hover:bg-rose-950/60 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 text-xs font-semibold cursor-pointer transition-colors"
            >
              Clear All History
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
