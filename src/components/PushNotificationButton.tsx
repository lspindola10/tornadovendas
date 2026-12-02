import { useState, useEffect, useRef } from 'react';
import { Bell, BellRing, BellOff, Send, Smartphone, CheckCircle2, Loader2, AlertTriangle } from 'lucide-react';
import {
  getPushStatus,
  enablePushNotifications,
  disablePushNotifications,
  sendTestPushNotification,
  syncExistingPushSubscription,
  type PushStatusInfo,
} from '../lib/pushService';

interface PushNotificationButtonProps {
  onNotify?: (text: string, type?: 'success' | 'info' | 'danger') => void;
}

export default function PushNotificationButton({ onNotify }: PushNotificationButtonProps) {
  const [status, setStatus] = useState<PushStatusInfo | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const refreshStatus = async () => {
    const info = await getPushStatus();
    setStatus(info);
  };

  useEffect(() => {
    refreshStatus();
    // Garante que uma inscrição existente neste navegador permaneça sincronizada com o servidor
    syncExistingPushSubscription();
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpen]);

  const handleEnable = async () => {
    setIsLoading(true);
    try {
      await enablePushNotifications();
      await refreshStatus();
      setMenuOpen(false);
      onNotify?.('Notificações Push ativadas! Você será avisado mesmo com o site fechado.', 'success');
    } catch (err: any) {
      onNotify?.(err?.message || 'Não foi possível ativar as notificações Push.', 'danger');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDisable = async () => {
    setIsLoading(true);
    try {
      await disablePushNotifications();
      await refreshStatus();
      setMenuOpen(false);
      onNotify?.('Notificações Push desativadas neste dispositivo.', 'info');
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao desativar Push.', 'danger');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTest = async () => {
    setIsTesting(true);
    try {
      const res = await sendTestPushNotification();
      if (res.sent > 0) {
        onNotify?.('Push de teste enviado! A notificação deve aparecer no seu dispositivo agora.', 'success');
      } else {
        onNotify?.('Nenhum dispositivo recebeu o teste. Tente desativar e ativar novamente.', 'danger');
      }
      setMenuOpen(false);
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao enviar teste de notificação.', 'danger');
    } finally {
      setIsTesting(false);
    }
  };

  if (!status) {
    return null;
  }

  const isSubscribed = status.subscribed;
  const isDenied = status.permission === 'denied';
  const iosNeedsInstall = status.iosNeedsInstall;

  return (
    <div className="relative" ref={menuRef}>
      {isSubscribed ? (
        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className="p-1.5 sm:px-2.5 sm:py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 rounded-xl text-emerald-300 transition-colors flex items-center gap-1.5 font-bold text-xs cursor-pointer"
          title="Notificações Push ativas neste dispositivo (clique para testar ou gerenciar)"
        >
          <BellRing className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden md:inline">Push Ativo</span>
        </button>
      ) : iosNeedsInstall ? (
        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className="p-1.5 sm:px-2.5 sm:py-1.5 bg-blue-600/20 hover:bg-blue-600/35 border border-blue-400/40 rounded-xl text-blue-200 transition-colors flex items-center gap-1.5 font-bold text-xs cursor-pointer"
          title="Como ativar notificações Push no iPhone/iPad"
        >
          <Smartphone className="w-3.5 h-3.5 text-blue-300" />
          <span className="hidden md:inline">Ativar no iPhone</span>
        </button>
      ) : isDenied ? (
        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className="p-1.5 sm:px-2.5 sm:py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 rounded-xl text-amber-300 transition-colors flex items-center gap-1.5 font-bold text-xs cursor-pointer"
          title="Notificações bloqueadas neste navegador"
        >
          <BellOff className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden md:inline">Push Bloqueado</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleEnable}
          disabled={isLoading || !status.supported}
          className="relative p-1.5 sm:px-2.5 sm:py-1.5 bg-blue-600 hover:bg-blue-500 border border-blue-400/40 rounded-xl text-white transition-colors flex items-center gap-1.5 font-bold text-xs cursor-pointer shadow-sm shadow-blue-600/30 disabled:opacity-50"
          title="Ativar notificações Push neste computador ou celular (funciona com o site fechado)"
        >
          {isLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Bell className="w-3.5 h-3.5" />
          )}
          <span className="hidden sm:inline">{isLoading ? 'Ativando...' : 'Ativar Push'}</span>
          {!isLoading && (
            <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-300 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-400 border border-[#0B192C]"></span>
            </span>
          )}
        </button>
      )}

      {/* Menu Popover */}
      {menuOpen && (
        <div className="absolute right-0 mt-2 w-72 sm:w-80 bg-white text-slate-800 rounded-2xl shadow-2xl border border-slate-200 p-4 z-50 text-left animate-fade-in">
          {isSubscribed ? (
            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200 shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                    Notificações Push Ativas
                  </h4>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                    Este dispositivo receberá alertas de novos cadastros mesmo com o site ou navegador fechado.
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={isTesting}
                  className="w-full py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {isTesting ? 'Enviando teste...' : 'Enviar Notificação de Teste'}
                </button>

                <button
                  type="button"
                  onClick={handleDisable}
                  disabled={isLoading}
                  className="w-full py-2 px-3 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-slate-600 border border-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <BellOff className="w-3.5 h-3.5" />
                  Desativar neste dispositivo
                </button>
              </div>
            </div>
          ) : iosNeedsInstall ? (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 shrink-0">
                  <Smartphone className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                    Instalar no iPhone / iPad
                  </h4>
                  <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                    A Apple exige instalar o painel na tela inicial para receber Push com o app fechado:
                  </p>
                </div>
              </div>
              <ol className="text-[11px] text-slate-700 space-y-1.5 pl-4 list-decimal bg-slate-50 p-3 rounded-xl border border-slate-200">
                <li>Toque no ícone <strong>Compartilhar</strong> (quadrado com seta para cima) no Safari.</li>
                <li>Role e toque em <strong>Adicionar à Tela de Início</strong>.</li>
                <li>Abra o app pelo novo ícone <strong>Tornado Vendas</strong> e clique em <strong>Ativar Push</strong>.</li>
              </ol>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-xl bg-amber-50 text-amber-600 border border-amber-200 shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                    Notificações Bloqueadas
                  </h4>
                  <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                    As notificações foram bloqueadas neste navegador. Clique no ícone de <strong>cadeado / ajustes</strong> ao lado do endereço do site, mude <strong>Notificações</strong> para <strong>Permitir</strong> e recarregue a página.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
