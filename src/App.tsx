import { useState, useEffect, useRef } from 'react';
import Header from './components/Header';
import MetricCard from './components/MetricCard';
import ClientForm from './components/ClientForm';
import ClientTable from './components/ClientTable';
import CustomerPortal from './components/CustomerPortal';
import LoginScreen from './components/LoginScreen';
import PendingApproval from './components/PendingApproval';
import UserManagement from './components/UserManagement';
import { useAuth } from './lib/AuthContext';
import { Client, INITIAL_CLIENTS, PLANS, ClientStatus } from './types';
import { sendClientToIxc, checkClientInIxc } from './lib/ixcService';
import { notifyNewClientPush } from './lib/pushService';
import { db, collection, doc, onSnapshot, setDoc, deleteDoc, updateDoc, query, orderBy, handleFirestoreError, OperationType } from './lib/firebase';
import { Info, CheckCircle2, AlertTriangle, Users, Monitor, ShieldCheck, HelpCircle, Activity, ServerCrash, X, Calendar, MapPin, Eye, ExternalLink, Check, Copy, LogOut, UserPlus, RefreshCw, Edit, Trash2 } from 'lucide-react';

export default function App() {
  const [clients, setClients] = useState<Client[]>([]);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'info' | 'danger' } | null>(null);
  
  // Toggle entre o Portal do Cliente (Inscrição Autônoma), ERP Administrativo (Provedor) e Gestão de Usuários
  const [viewMode, setViewMode] = useState<'customer' | 'admin' | 'users'>('admin'); // Padrão é admin para funcionários logados
  const [isSharedPortal, setIsSharedPortal] = useState(false);
  const [notificationClient, setNotificationClient] = useState<Client | null>(null);
  const [isSyncingIxcId, setIsSyncingIxcId] = useState<string | null>(null);
  const [notifIxcLookup, setNotifIxcLookup] = useState<{
    loading: boolean;
    exists?: boolean;
    ixcId?: string;
    razao?: string;
  }>({ loading: false });
  const [modalIxcError, setModalIxcError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  
  const { currentUser, appUser, loading, logout } = useAuth();

  const isFirstLoad = useRef(true);
  const previousClientsRef = useRef<Client[]>([]);
  const toastTimerRef = useRef<any>(null);

  // Mostra mensagens flutuantes temporárias (Toasts) com controle de tempo adaptativo
  const triggerToast = (text: string, type: 'success' | 'info' | 'danger' = 'success', duration = type === 'danger' ? 7500 : 4500) => {
    setToastMessage({ text, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, duration);
  };

  // Sincronização em Tempo Real com Firestore
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isCustomerMode = params.get('mode') === 'cliente' || params.get('portal') === 'true';
    if (isCustomerMode) {
      setIsSharedPortal(true);
      setViewMode('customer');
      // No modo cliente (portal público), não tentamos ler a lista de clientes para evitar erro de permissão e proteger a privacidade.
      return;
    }

    // Apenas tenta ler a lista de clientes se o usuário estiver autenticado
    if (!currentUser) {
      isFirstLoad.current = true;
      previousClientsRef.current = [];
      return;
    }

    const playNotificationSound = () => {
      try {
        const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
        const playTone = (freq: number, start: number, duration: number) => {
          const osc = audioContext.createOscillator();
          const gain = audioContext.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.15, start);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
          osc.connect(gain);
          gain.connect(audioContext.destination);
          osc.start(start);
          osc.stop(start + duration);
        };
        const now = audioContext.currentTime;
        playTone(523.25, now, 0.4); // Tone 1
        playTone(659.25, now + 0.12, 0.5); // Tone 2
      } catch (error) {
        console.warn('Audio context blocked or unsupported:', error);
      }
    };

    const clientsCollectionRef = collection(db, 'clients');
    const q = query(clientsCollectionRef, orderBy('createdAt', 'desc'));

    const unsubscribe = onSnapshot(q, async (snapshot) => {

      const list: Client[] = [];
      snapshot.forEach((d) => {
        list.push({ ...d.data(), id: d.id } as Client);
      });

      // Ordenação secundária por data de criação
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      // Se não for o primeiro carregamento, verifica se tem novos registros
      if (!isFirstLoad.current) {
        const previousIds = new Set(previousClientsRef.current.map((c) => c.id));
        const newClients = list.filter((c) => !previousIds.has(c.id));

        if (newClients.length > 0) {
          // Verifica se Web Push já está ativo neste dispositivo para evitar notificação duplicada
          let hasActiveWebPush = false;
          if ('serviceWorker' in navigator) {
            try {
              const reg = await navigator.serviceWorker.getRegistration('/');
              const sub = reg ? await reg.pushManager.getSubscription() : null;
              hasActiveWebPush = Boolean(sub);
            } catch {
              hasActiveWebPush = false;
            }
          }

          newClients.forEach((newC) => {
            playNotificationSound();
            const planInfo = PLANS.find((p) => p.id === newC.planId);
            const mensagem = `Notificação: O cliente "${newC.name}" realizou cadastro no plano ${planInfo?.speed || 'Turbinado'}!`;
            
            triggerToast(mensagem, 'success');

            // Fallback local caso o Web Push ainda não esteja ativo neste dispositivo
            if (!hasActiveWebPush && 'Notification' in window && Notification.permission === 'granted') {
              new Notification('Tornado Fibra - Novo Cadastro!', {
                body: `O cliente "${newC.name}" solicitou o plano de ${planInfo?.speed || 'Internet'}. Verifique o painel para agendar a instalação!`,
                requireInteraction: true
              });
            }
          });
        }
      } else {
        isFirstLoad.current = false;
      }

      previousClientsRef.current = list;
      setClients(list);
      localStorage.setItem('conecta_fiber_clients', JSON.stringify(list));
    }, (error) => {
      // Apenas ignora em vez de dar throw se for erro de permissão no onSnapshot
      console.error('Erro no onSnapshot:', error);
    });

    return () => {
      unsubscribe();
    };
  }, [currentUser]);

  // Abre automaticamente a ficha do cliente ao clicar na notificação Push (app fechado ou em segundo plano)
  useEffect(() => {
    if (isSharedPortal || clients.length === 0) return;

    const params = new URLSearchParams(window.location.search);
    const openClientId = params.get('openClient');
    if (openClientId) {
      const target = clients.find((c) => c.id === openClientId);
      if (target) {
        setViewMode('admin');
        setNotificationClient(target);
        setModalIxcError(null);
      }
      params.delete('openClient');
      const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
      window.history.replaceState({}, '', cleanUrl);
    }

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OPEN_CLIENT_NOTIFICATION' && event.data?.clientId) {
        const target = clients.find((c) => c.id === event.data.clientId);
        if (target) {
          setViewMode('admin');
          setNotificationClient(target);
          setModalIxcError(null);
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    }
  }, [clients, isSharedPortal]);

  // Consulta automática no IXC se o cliente da notificação já possui cadastro no ERP
  useEffect(() => {
    if (notificationClient && !notificationClient.ixcId && notificationClient.cpf) {
      let active = true;
      setNotifIxcLookup({ loading: true });
      checkClientInIxc(notificationClient.cpf)
        .then(res => {
          if (active) {
            if (res.success && res.exists && res.ixcId) {
              setNotifIxcLookup({
                loading: false,
                exists: true,
                ixcId: res.ixcId,
                razao: res.razao
              });
            } else {
              setNotifIxcLookup({ loading: false, exists: false });
            }
          }
        })
        .catch(() => {
          if (active) setNotifIxcLookup({ loading: false });
        });
      return () => {
        active = false;
      };
    } else {
      setNotifIxcLookup({ loading: false });
    }
  }, [notificationClient?.id, notificationClient?.ixcId, notificationClient?.cpf]);

  // Salvar cliente (Criar ou Atualizar)
  const handleSaveClient = async (savedClient: Client) => {
    try {
      const exists = clients.some(c => c.id === savedClient.id);
      
      const clientToSave = { ...savedClient };
      if (!exists && !clientToSave.selfRegistered) {
        clientToSave.registeredBy = appUser?.name || 'Admin';
        if (!clientToSave.ixcId) {
          clientToSave.ixcStatus = 'Aguardando envio ao IXC';
        }
      }

      const docRef = doc(db, 'clients', clientToSave.id);
      await setDoc(docRef, clientToSave);
      
      if (exists) {
        triggerToast(`Cadastro de "${savedClient.name}" atualizado com sucesso!`, 'info');
      } else {
        triggerToast(`Assinatura ativa! Técnico agendado no plano ${PLANS.find(p => p.id === savedClient.planId)?.speed}!`, 'success');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'clients');
    }
    setEditingClient(null);
    setIsFormModalOpen(false);
  };

  // Aprovar e enviar para o IXC dentro da modal de conferência da ficha
  const handleApproveAndSendToIxc = async (client: Client) => {
    setIsSyncingIxcId(client.id);
    setModalIxcError(null);
    try {
      triggerToast(`Conferindo e cadastrando "${client.name}" no IXC Soft...`, 'info');
      const result = await sendClientToIxc(client);
      if (result.success && result.ixcId) {
        const docRef = doc(db, 'clients', client.id);
        await updateDoc(docRef, {
          ixcId: result.ixcId,
          ixcStatus: 'Sincronizado',
          status: 'Ativo',
          isNewNotification: false
        });
        setNotificationClient(null);
        setModalIxcError(null);
        if (result.alreadyExists) {
          triggerToast(`⚠️ "${client.name}" já constava no IXC (ID #${result.ixcId}). Cadastro vinculado com sucesso sem duplicar!`, 'info');
        } else {
          triggerToast(`🎉 Concluído! Cliente "${client.name}" cadastrado no IXC Soft com o ID #${result.ixcId}!`, 'success');
        }
      } else {
        const errorMsg = result.error || 'Falha ao processar cadastro no IXC';
        setModalIxcError(errorMsg);
        triggerToast(`Aviso IXC: ${errorMsg}`, 'danger');
      }
    } catch (err: any) {
      const errorMsg = err?.message || 'Falha desconhecida';
      setModalIxcError(errorMsg);
      triggerToast(`Erro de conexão com IXC: ${errorMsg}`, 'danger');
    } finally {
      setIsSyncingIxcId(null);
    }
  };

  // Sincronizar cliente específico com o IXC Soft
  const handleSyncClientToIxc = async (client: Client) => {
    setIsSyncingIxcId(client.id);
    try {
      triggerToast(`Conferindo e enviando "${client.name}" para o IXC Soft...`, 'info');
      const result = await sendClientToIxc(client);
      if (result.success && result.ixcId) {
        const docRef = doc(db, 'clients', client.id);
        await updateDoc(docRef, {
          ixcId: result.ixcId,
          ixcStatus: 'Sincronizado'
        });
        if (result.alreadyExists) {
          triggerToast(`⚠️ "${client.name}" já constava no IXC (ID #${result.ixcId}). Cadastro vinculado com sucesso sem duplicar!`, 'info');
        } else {
          triggerToast(`Cliente cadastrado no IXC com sucesso! Código: #${result.ixcId}`, 'success');
        }
        return result;
      } else {
        const errorMsg = result.error || 'Falha ao processar cadastro no IXC';
        triggerToast(`Aviso IXC: ${errorMsg}`, 'danger');
        return { success: false, error: errorMsg };
      }
    } catch (err: any) {
      const errorMsg = err?.message || 'Falha desconhecida';
      triggerToast(`Erro de conexão com IXC: ${errorMsg}`, 'danger');
      return { success: false, error: errorMsg };
    } finally {
      setIsSyncingIxcId(null);
    }
  };

  // Callback de sucesso vindo do portal público do próprio cliente (Autocadastro)
  const handleClientSelfSubscribe = async (newClient: Client) => {
    try {
      const docRef = doc(db, 'clients', newClient.id);
      // Garante que é tratado como notificação recente para que o ERP exiba o balão
      const clientWithProps: Client = {
        ...newClient,
        selfRegistered: true,
        isNewNotification: true
      };
      await setDoc(docRef, clientWithProps);
      // Dispara notificação Push em segundo plano para todos os PCs e celulares da equipe
      void notifyNewClientPush(clientWithProps.id);
      triggerToast(`Olá ${newClient.name}! Sua solicitação de banda larga Fibra foi enviada para o faturamento!`, 'success');
    } catch (error: any) {
      console.error("Erro ao salvar cadastro do cliente:", error);
      triggerToast('Ocorreu um erro de permissão ao salvar seu cadastro. Contate o provedor.', 'danger');
    }
  };

  // Deletar cliente
  const handleDeleteClient = async (id: string) => {
    const clientToRemove = clients.find(c => c.id === id);
    try {
      const docRef = doc(db, 'clients', id);
      await deleteDoc(docRef);
      if (clientToRemove) {
        triggerToast(`Cadastro de "${clientToRemove.name}" foi excluído com sucesso.`, 'info');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `clients/${id}`);
    }
    
    if (editingClient && editingClient.id === id) {
      setEditingClient(null);
    }
    if (notificationClient && notificationClient.id === id) {
      setNotificationClient(null);
      setModalIxcError(null);
    }
  };

  // Mudar status rapidamente
  const handleStatusChange = async (id: string, newStatus: ClientStatus) => {
    const client = clients.find(c => c.id === id);
    if (!client) return;
    try {
      const docRef = doc(db, 'clients', id);
      await updateDoc(docRef, { status: newStatus });
      triggerToast(`Sinal de "${client.name}" foi atualizado para [${newStatus}].`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `clients/${id}`);
    }
  };

  // Arquivar ou descartar a notificação
  const handleDismissNotification = async (id: string) => {
    try {
      const docRef = doc(db, 'clients', id);
      await updateDoc(docRef, { isNewNotification: false });
      triggerToast('Notificação arquivada!', 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `clients/${id}`);
    }
    if (notificationClient && notificationClient.id === id) {
      setNotificationClient(null);
    }
  };


  // Iniciar edição de cliente
  const handleStartEdit = (client: Client) => {
    setEditingClient(client);
    triggerToast(`Modo edição ERP: Carregando dados de ${client.name}`, 'info');
    
    // Rola de volta para o topo do formulário suavemente
    const formElement = document.getElementById('registration-form-card');
    if (formElement) {
      formElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const calculateMrr = () => {
    return clients.reduce((acc, client) => {
      if (client.status === 'Ativo') {
        const plan = PLANS.find(p => p.id === client.planId);
        return acc + (plan?.price || 0);
      }
      return acc;
    }, 0);
  };

  // Verifica Autenticação primeiro
  if (!isSharedPortal) {
    if (loading) {
      return (
        <div className="min-h-screen bg-slate-900 flex items-center justify-center">
          <div className="w-8 h-8 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin"></div>
        </div>
      );
    }

    if (!currentUser) {
      return <LoginScreen />;
    }

    if (appUser?.status === 'pending') {
      return <PendingApproval />;
    }
    
    if (appUser?.status === 'rejected') {
      return (
        <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
          <div className="bg-white p-8 rounded-2xl max-w-md w-full text-center space-y-6">
            <div className="mx-auto w-20 h-20 bg-rose-100 rounded-full flex items-center justify-center">
              <X className="w-10 h-10 text-rose-500" />
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-bold text-slate-900">Acesso Bloqueado</h2>
              <p className="text-slate-600 text-sm">Sua conta foi desativada pelo administrador. Se achar que isso é um erro, entre em contato com o suporte.</p>
            </div>
            <button
              onClick={logout}
              className="w-full flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-3 rounded-xl transition-all border border-slate-300"
            >
              <LogOut className="w-4 h-4" />
              Sair e Voltar ao Login
            </button>
          </div>
        </div>
      );
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950 font-sans flex flex-col" id="app-root-container">
      
      {/* Top Navbar Header */}
      <Header clientCount={clients.length} totalMrr={calculateMrr()} isAdmin={!isSharedPortal} onNotify={triggerToast} />

      {/* Top Navigation Bar do ERP */}
      {!isSharedPortal && (
        <div className="bg-white border-b border-slate-200/90 py-3 px-4 sm:px-6 lg:px-8 shadow-xs">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs font-sans">
            
            {/* Abas Principais de Navegação */}
            <div className="flex items-center flex-wrap rounded-xl bg-slate-100/90 p-1 border border-slate-200/90 gap-1">
              {/* Aba: Painel de Vendas */}
              <button
                onClick={() => setViewMode('admin')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-bold transition-all cursor-pointer text-xs ${
                  viewMode === 'admin'
                    ? 'bg-blue-600 text-white shadow-xs border border-blue-600'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                <Monitor className={`w-4 h-4 ${viewMode === 'admin' ? 'text-white' : 'text-slate-400'}`} />
                <span>Painel de Vendas</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded-md font-mono ${
                  viewMode === 'admin' ? 'bg-blue-700/80 text-white' : 'bg-slate-200/80 text-slate-600'
                }`}>
                  {clients.length}
                </span>
              </button>

              {/* Aba: Gestão de Equipe (Admin) */}
              {appUser?.role === 'admin' && (
                <button
                  onClick={() => setViewMode('users')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg font-bold transition-all cursor-pointer text-xs ${
                    viewMode === 'users'
                      ? 'bg-blue-600 text-white shadow-xs border border-blue-600'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  <ShieldCheck className={`w-4 h-4 ${viewMode === 'users' ? 'text-white' : 'text-slate-400'}`} />
                  <span>Gestão de Equipe</span>
                </button>
              )}

              {/* Aba: Visualizar Portal (Para simular ou ver como o cliente vê) */}
              <button
                onClick={() => {
                  setViewMode('customer');
                  setEditingClient(null);
                }}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-bold transition-all cursor-pointer text-xs ${
                  viewMode === 'customer'
                    ? 'bg-blue-600 text-white shadow-xs border border-blue-600'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                <Eye className={`w-4 h-4 ${viewMode === 'customer' ? 'text-white' : 'text-slate-400'}`} />
                <span>Visualizar Portal</span>
              </button>
            </div>

            {/* Ações Rápidas: Copiar link de vendas e abrir portal */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const link = `${window.location.origin}${window.location.pathname}?mode=cliente`;
                  navigator.clipboard.writeText(link);
                  setCopiedLink(true);
                  setToastMessage({
                    text: 'Link de autocadastro copiado com sucesso! Envie aos clientes.',
                    type: 'success'
                  });
                  setTimeout(() => setCopiedLink(false), 2500);
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer shadow-3xs ${
                  copiedLink
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                }`}
                title="Copiar link oficial para o cliente assinar"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-blue-600" />}
                <span>{copiedLink ? 'Link Copiado!' : 'Copiar Link de Vendas'}</span>
              </button>

              <a
                href={`${window.location.origin}${window.location.pathname}?mode=cliente`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors cursor-pointer shadow-3xs"
                title="Abrir a visão do cliente em uma nova aba"
              >
                <ExternalLink className="w-3.5 h-3.5 text-white" />
                <span>Abrir Portal</span>
              </a>
            </div>

          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">

        {/* MODO PORTAL DO CLIENTE (Autoatendimento Intuitivo) */}
        {viewMode === 'customer' ? (
          <div className="animate-fade-in space-y-6">
            <CustomerPortal onRegisterSuccess={handleClientSelfSubscribe} />
          </div>
        ) : viewMode === 'users' ? (
          /* MODO GESTÃO DE USUÁRIOS */
          <div className="animate-fade-in space-y-6">
            <UserManagement />
          </div>
        ) : (
          /* MODO ERP ADMINISTRATIVO (Gestão e faturamento) */
          <div className="animate-fade-in space-y-6">
            
            {/* Cartões de Indicadores Chave de Desempenho (Dashboards) */}
            <MetricCard clients={clients} />

            {/* Alerta de Novos Cadastros via Portal de Autoatendimento */}
            {clients.some(c => c.isNewNotification) && (
              <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-red-500 border-2 border-red-400 rounded-2xl p-5 shadow-xl shadow-orange-500/30 space-y-4 relative overflow-hidden animate-pulse">
                <div className="absolute top-0 right-0 w-40 h-40 bg-white/20 rounded-full blur-3xl -mt-10 -mr-10"></div>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/20 pb-4 relative z-10">
                  <div className="flex items-center gap-3.5">
                    <span className="relative flex h-5 w-5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-yellow-200 opacity-100"></span>
                      <span className="relative inline-flex rounded-full h-5 w-5 bg-yellow-400 border-2 border-white"></span>
                    </span>
                    <div className="text-left">
                      <h3 className="text-lg font-black text-white font-sans flex items-center gap-1.5 drop-shadow-md">
                        NOVO CADASTRO RECEBIDO! ({clients.filter(c => c.isNewNotification).length})
                      </h3>
                      <p className="text-sm text-orange-50 font-sans font-bold drop-shadow-sm">
                        Um cliente preencheu o formulário de Autoatendimento. Atenda imediatamente!
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-black bg-white text-red-600 px-3.5 py-1.5 rounded-full shadow-lg border border-red-100 uppercase tracking-widest animate-bounce mt-2 sm:mt-0">
                    ATENÇÃO
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {clients.filter(c => c.isNewNotification).map(newC => {
                    const planInfo = PLANS.find(p => p.id === newC.planId);
                    return (
                      <div 
                        key={newC.id} 
                        className="bg-white border border-slate-200/80 rounded-xl p-3 flex items-center justify-between gap-3 shadow-2xs hover:border-blue-300 transition-colors"
                      >
                        <div className="truncate text-left">
                          <p className="font-extrabold text-slate-900 text-xs truncate max-w-[120px]" title={newC.name}>
                            {newC.name}
                          </p>
                          <p className="text-[10px] text-slate-500 font-sans mt-0.5">
                            {planInfo?.speed || 'Fibra'} • Dia {newC.dueDate}
                          </p>
                        </div>
                        <div className="flex gap-1 flex-shrink-0">
                          <button
                            onClick={() => setNotificationClient(newC)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] bg-blue-600 hover:bg-blue-700 text-white font-black rounded-lg transition-colors cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            Ver Ficha
                          </button>
                          <button
                            onClick={() => handleDismissNotification(newC.id)}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-lg text-[10px] transition-colors cursor-pointer"
                            title="Arquivar aviso"
                          >
                            OK
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Botão de Ação: Novo Contrato Manual */}
            <div className="w-full mb-6">
              <button 
                onClick={() => setIsFormModalOpen(true)}
                className="w-full bg-[#0B192C] hover:bg-[#0F223D] border border-[#1E293B] text-white rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs hover:shadow-md transition-all group cursor-pointer text-left"
              >
                <div className="flex items-center gap-3.5">
                  <div className="bg-blue-600 p-3 rounded-xl group-hover:scale-105 shadow-sm shadow-blue-500/25 transition-transform text-white shrink-0">
                    <UserPlus className="w-6 h-6 text-white" />
                  </div>
                  <div>
                    <h3 className="text-lg sm:text-xl font-black font-sans tracking-wide text-white">
                      NOVO CONTRATO
                    </h3>
                    <p className="text-slate-300 text-xs font-sans mt-0.5">
                      Clique aqui para abrir a ficha de cadastro e inserir um novo assinante manualmente.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 group-hover:bg-blue-500 text-white font-bold text-xs rounded-xl shadow-xs transition-colors shrink-0">
                  <UserPlus className="w-4 h-4" />
                  <span>Cadastrar Assinante</span>
                </div>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              
              {/* Lado Direito: Listagem, pesquisas avançadas e alterações de status */}
              <div className="lg:col-span-12 space-y-4">
                <ClientTable 
                  clients={clients} 
                  onEdit={handleStartEdit} 
                  onDelete={handleDeleteClient} 
                  onStatusChange={handleStatusChange} 
                  onSyncIxc={handleSyncClientToIxc}
                />
              </div>

            </div>
          </div>
        )}

      </main>

      {/* Footer Area */}
      <footer className="bg-white border-t border-slate-200 text-slate-600 py-6 text-center text-xs mt-12 font-sans shadow-xs">
        <div className="max-w-7xl mx-auto px-4 space-y-2">
          <p>© 2026 Tornado Fibra Telecomunicações Ltda. Todos os direitos reservados.</p>
          <p className="text-[10px] text-slate-400">
            Plataforma interna ERP e de Vendas integrada homologada pela ANATEL para cadastro de faturas de banda larga residencial de alta velocidade de Tornado Fibra.
          </p>
        </div>
      </footer>

      {/* Modal Notification para Detalhes do Cliente */}
      {notificationClient && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl overflow-hidden animate-slide-up relative border border-slate-200">
            {/* Cabeçalho */}
            <div className="bg-[#0B192C] text-white p-5 flex justify-between items-center border-b border-[#1E293B]">
              <div className="text-left">
                <span className="text-[10px] font-mono tracking-widest text-emerald-400 font-black uppercase flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping"></span>
                  Ficha do Cliente • Autoatendimento Portal
                </span>
                <h4 className="text-base font-black mt-1 text-white max-w-[320px] truncate">{notificationClient.name}</h4>
              </div>
              <button 
                onClick={() => { setNotificationClient(null); setModalIxcError(null); }} 
                className="text-slate-300 hover:text-white p-1.5 rounded-lg bg-[#0F223D] hover:bg-[#1E293B] border border-[#1E3A5F] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo */}
            <div className="p-6 space-y-5 text-sm text-slate-650 bg-white max-h-[70vh] overflow-y-auto">
              
              {/* Plano Selecionado */}
              <div className="flex justify-between items-center p-3.5 rounded-xl bg-emerald-50 border border-emerald-100">
                <div className="text-left">
                  <span className="text-[10px] text-emerald-700 uppercase font-black tracking-wider block">Plano Selecionado</span>
                  <span className="text-sm font-black text-emerald-800">
                    {PLANS.find(p => p.id === notificationClient.planId)?.speed} ({PLANS.find(p => p.id === notificationClient.planId)?.name})
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-slate-500 uppercase font-bold tracking-wider block">Preço / Vencimento</span>
                  <span className="text-sm font-black text-slate-900">
                    R$ {PLANS.find(p => p.id === notificationClient.planId)?.price.toFixed(2).replace('.', ',')} • Dia {notificationClient.dueDate}
                  </span>
                </div>
              </div>

              {/* Informações Pessoais */}
              <div className="space-y-2 text-left">
                <h5 className="text-xs font-black uppercase text-slate-800 tracking-wider">Identificação & Contatos</h5>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200/60 font-sans">
                  <p className="text-slate-700"><strong>Nome:</strong> <span className="font-extrabold text-slate-900">{notificationClient.name}</span></p>
                  <p className="text-slate-700"><strong>CPF:</strong> <span className="font-bold text-slate-900">{notificationClient.cpf}</span></p>
                  <p className="text-slate-700"><strong>Telefone:</strong> <span className="font-bold text-slate-900">{notificationClient.phone}</span></p>
                  <p className="text-slate-700"><strong>E-mail:</strong> <span className="font-bold text-slate-900 text-xs block truncate" title={notificationClient.email}>{notificationClient.email}</span></p>
                  {notificationClient.naturalidade && <p className="text-slate-700"><strong>Naturalidade:</strong> <span className="font-bold text-slate-900">{notificationClient.naturalidade}</span></p>}
                  {notificationClient.birthDate && <p className="text-slate-700"><strong>Nascimento:</strong> <span className="font-bold text-slate-900">{notificationClient.birthDate.split('-').reverse().join('/')}</span></p>}
                  {(notificationClient.motherName || notificationClient.fatherName) && (
                    <div className="sm:col-span-2 text-slate-800 text-xs bg-white p-3 rounded-xl border border-slate-200 mt-1">
                      <span className="text-[10px] text-slate-400 uppercase font-black tracking-wider block mb-1">Filiação</span>
                      {notificationClient.motherName && <p><strong>Mãe:</strong> {notificationClient.motherName}</p>}
                      {notificationClient.fatherName && <p className="mt-0.5"><strong>Pai:</strong> {notificationClient.fatherName}</p>}
                    </div>
                  )}
                </div>
              </div>

              {/* Endereço de Instalação */}
              <div className="space-y-2 text-left">
                <h5 className="text-xs font-black uppercase text-slate-800 tracking-wider flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-orange-500" /> Endereço de Instalação Física (CTO)
                </h5>
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/60 space-y-1.5 font-sans">
                  <p className="font-black text-slate-900">{notificationClient.address}, Nº {notificationClient.number}</p>
                  <p className="text-slate-600">Bairro: <span className="font-bold text-slate-800">{notificationClient.neighborhood}</span></p>
                  <p className="text-slate-600">CEP: <span className="font-bold text-slate-800">{notificationClient.cep}</span></p>
                  <p className="text-slate-500 text-xs">{notificationClient.city}</p>
                  {notificationClient.addressReference && (
                    <div className="bg-amber-50 border border-amber-200/80 p-2.5 rounded-lg mt-2 text-xs text-amber-900">
                      <strong className="block text-amber-950 font-black mb-0.5">Ponto de Referência:</strong>
                      {notificationClient.addressReference}
                    </div>
                  )}
                </div>
              </div>

              {/* Serviços Adicionais */}
              {notificationClient.additionalServices && notificationClient.additionalServices.length > 0 && (
                <div className="space-y-1.5 text-left pt-1">
                  <span className="text-[10px] text-slate-500 uppercase font-black tracking-wider block">Adicionais Contratados</span>
                  <div className="flex flex-wrap gap-1.5">
                    {notificationClient.additionalServices.map((srv, idx) => (
                      <span key={idx} className="inline-block text-[10px] font-extrabold bg-blue-50 text-blue-700 px-2.5 py-0.5 rounded-md border border-blue-100">
                        {srv}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Data e hora de criação */}
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-sans">
                <span>Registrado em: {new Date(notificationClient.createdAt).toLocaleString('pt-BR')}</span>
                <span className="font-extrabold text-orange-600 bg-orange-50 px-2 py-0.5 rounded border border-orange-100 uppercase text-[9px] tracking-wide">
                  Autoatendimento
                </span>
              </div>

              {/* Status no Sistema IXC Soft */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-left">
                <span className="text-[10px] text-slate-500 uppercase font-black tracking-wider block">Status no Sistema IXC Soft</span>
                {notificationClient.ixcId ? (
                  <div className="flex items-center gap-1.5 text-xs font-black text-emerald-700 mt-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Cadastrado no IXC Soft • ID #{notificationClient.ixcId} (Sincronizado)</span>
                  </div>
                ) : notifIxcLookup.loading ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500 mt-1 font-medium">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-600" />
                    <span>Consultando se este CPF já existe no IXC...</span>
                  </div>
                ) : notifIxcLookup.exists && notifIxcLookup.ixcId ? (
                  <div className="mt-1.5 p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-left">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                      <div className="text-xs">
                        <span className="font-black text-amber-900 block">
                          Cliente Já Cadastrado no IXC Soft!
                        </span>
                        <span className="text-amber-800 text-[11px] block mt-0.5">
                          Encontrado no IXC com o <strong>ID #{notifIxcLookup.ixcId}</strong> ({notifIxcLookup.razao}).
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-600 font-bold mt-1">
                    Novo Cliente (Não consta cadastro prévio no IXC)
                  </p>
                )}
              </div>

              {/* Ações de Gestão e Conferência */}
              <div className="border-t border-slate-150 pt-4 space-y-2.5">
                <span className="text-xs font-bold text-slate-700 block text-left">Ações de Conferência:</span>
                
                {/* Alerta de Erro IXC dentro da modal para conferência imediata */}
                {modalIxcError && (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 flex items-start gap-2.5 text-xs text-left animate-shake">
                    <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <strong className="block font-black text-rose-950 mb-0.5">Aviso do IXC Soft:</strong>
                      <p className="leading-relaxed">{modalIxcError}</p>
                    </div>
                  </div>
                )}

                {/* Botão de Envio para o IXC APÓS CONFERIR */}
                {!notificationClient.ixcId && (
                  <button
                    disabled={isSyncingIxcId === notificationClient.id}
                    onClick={() => handleApproveAndSendToIxc(notificationClient)}
                    className={`w-full py-3 rounded-xl text-white font-black text-xs cursor-pointer flex items-center justify-center gap-2 shadow-md transition-all disabled:opacity-50 ${
                      notifIxcLookup.exists 
                        ? 'bg-blue-600 hover:bg-blue-700 shadow-blue-500/25 ring-2 ring-blue-500/30' 
                        : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/25 ring-2 ring-emerald-500/30'
                    }`}
                  >
                    <Check className="w-4 h-4 stroke-[3]" />
                    {isSyncingIxcId === notificationClient.id 
                      ? 'Processando no IXC...' 
                      : notifIxcLookup.exists && notifIxcLookup.ixcId
                        ? `🔗 Vincular a este Cadastro Existente no IXC (#${notifIxcLookup.ixcId})`
                        : '🚀 Dados Conferidos! Aprovar e Cadastrar no IXC'}
                  </button>
                )}

                <div className="flex flex-col gap-2 font-sans pt-1">
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        const clientToEdit = notificationClient;
                        setNotificationClient(null);
                        setModalIxcError(null);
                        handleStartEdit(clientToEdit);
                      }}
                      className="flex-1 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-black text-xs cursor-pointer flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <Edit className="w-3.5 h-3.5 text-amber-600" />
                      ✏️ Corrigir / Editar
                    </button>

                    <button
                      onClick={() => {
                        handleDismissNotification(notificationClient.id);
                        setNotificationClient(null);
                        setModalIxcError(null);
                      }}
                      className="flex-1 py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-xl text-xs font-black cursor-pointer transition-colors"
                    >
                      📁 Marcar Como Lido
                    </button>
                  </div>

                  {/* Opção de Exclusão por Falta de Viabilidade */}
                  <button
                    type="button"
                    onClick={() => {
                      const msg = notificationClient.ixcId
                        ? `ATENÇÃO: Este cliente já consta no IXC (ID #${notificationClient.ixcId}).\n\nDeseja realmente EXCLUIR o cadastro de "${notificationClient.name}" do portal por falta de viabilidade / cancelamento?`
                        : `Deseja realmente EXCLUIR o cadastro de "${notificationClient.name}" por falta de viabilidade técnica?\n\nEsta ação apagará permanentemente a solicitação.`;
                      if (window.confirm(msg)) {
                        const idToDelete = notificationClient.id;
                        setNotificationClient(null);
                        setModalIxcError(null);
                        handleDeleteClient(idToDelete);
                      }
                    }}
                    className="w-full py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-black text-xs cursor-pointer flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                    🗑️ Excluir Cadastro (Sem Viabilidade)
                  </button>
                </div>
              </div>

            </div>

            {/* Rodapé modal */}
            <div className="bg-slate-50 px-6 py-4 border-t border-slate-150 flex justify-end">
              <button
                onClick={() => { setNotificationClient(null); setModalIxcError(null); }}
                className="px-4 py-2 bg-[#0B192C] hover:bg-[#0F223D] text-white rounded-xl text-xs font-bold cursor-pointer transition-colors"
              >
                Voltar à Lista
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Modal Ficha de Cadastro (Novo ou Edição) */}
      {(isFormModalOpen || editingClient) && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-transparent w-full max-w-4xl max-h-[95vh] overflow-y-auto relative rounded-3xl pb-10">
            <button 
              onClick={() => { setIsFormModalOpen(false); setEditingClient(null); }} 
              className="absolute top-4 right-4 p-2 bg-[#0F223D] hover:bg-[#1E293B] border border-[#1E3A5F] rounded-full text-slate-200 z-10 transition-colors shadow-md cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <ClientForm 
              onSave={handleSaveClient} 
              editingClient={editingClient} 
              onCancelEdit={() => { setIsFormModalOpen(false); setEditingClient(null); }} 
            />
          </div>
        </div>
      )}

      {/* Toast Notificação Flutuante Global (Prioridade visual absoluta com z-[9999] acima de qualquer modal) */}
      {toastMessage && (
        <aside 
          role="status"
          aria-live="polite"
          className={`fixed top-5 right-5 z-[9999] flex items-start gap-3 px-5 py-4 rounded-2xl shadow-2xl border text-xs sm:text-sm font-bold transition-all max-w-[460px] animate-fade-in ${
            toastMessage.type === 'success' 
              ? 'bg-emerald-50 text-emerald-950 border-emerald-300 shadow-emerald-500/20' 
              : toastMessage.type === 'danger'
              ? 'bg-rose-50 text-rose-950 border-rose-300 shadow-rose-500/20'
              : 'bg-indigo-50 text-indigo-950 border-indigo-300 shadow-indigo-500/20'
          }`}
        >
          {toastMessage.type === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />}
          {toastMessage.type === 'danger' && <AlertTriangle className="w-5 h-5 text-rose-600 flex-shrink-0 mt-0.5" />}
          {toastMessage.type === 'info' && <Info className="w-5 h-5 text-indigo-600 flex-shrink-0 mt-0.5" />}
          <div className="flex-1 text-left leading-snug">
            {toastMessage.text}
          </div>
          <button 
            type="button" 
            onClick={() => setToastMessage(null)}
            className="text-slate-400 hover:text-slate-700 p-1 -mr-1 rounded-lg transition-colors cursor-pointer"
            title="Fechar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </aside>
      )}

    </div>
  );
}
