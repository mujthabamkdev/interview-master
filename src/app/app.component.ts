import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, inject, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { createClient } from '@supabase/supabase-js';

type View = 'Today' | 'Interviews' | 'Learning' | 'Progress' | 'Profile' | 'Connections';
interface Profile { name: string; role: string; experience: number; location: string; targetMarket: string; targetDate: string; weeklyHours: number; focus: string; cvName: string; cvSize: number; }
interface Round { id: string; title: string; category: string; duration: number; description: string; questions: string[]; }
interface Turn { role: 'interviewer' | 'candidate'; content: string; }
interface Session { id: string; title: string; date: string; minutes: number; answers: number; strict: boolean; transcript: Turn[]; assessment?: any; source: 'local' | 'server'; round?: string; }

@Component({ selector: 'app-root', standalone: true, changeDetection: ChangeDetectionStrategy.Eager, imports: [CommonModule, FormsModule], templateUrl: './app.component.html', styleUrls: ['./app.component.css', './workspace-theme.css'] })
export class AppComponent implements OnInit, OnDestroy {
  @ViewChild('cameraPreview') cameraPreview?: ElementRef<HTMLVideoElement>;
  readonly api = typeof window !== 'undefined' ? String((window as any).__INTERVIEW_API_BASE__ || '').replace(/\/$/, '') : '';
  get serviceAddress(): string { return this.api || (location.hostname === '127.0.0.1' && location.port === '4200' ? 'http://127.0.0.1:4317' : location.origin); }
  accessToken = sessionStorage.getItem('im-access-token') || '';
  authBusy = false;
  authLabel = sessionStorage.getItem('im-auth-label') || '';
  authError = '';
  authConfig: any;
  providers: any[] = [];
  private temporaryWork: Record<string, any> = {};
  private protectedTaskAnswers: Record<string,string> = {};
  checkingProvider = '';
  backendProfile: any;
  curriculum: any[] = [];
  learningPlan: any;
  nativeLab: any;
  nativeCode = '';
  nativeBusy = false;
  nativeResults: {passed:boolean;message:string}[] = [];
  nativeError = '';
  cancelBusy = false;
  exercise: any;
  exerciseAnswer = '';
  labCode = '';
  labBusy = false;
  labError = '';
  labResults: {passed:boolean;message:string}[] = [];
  labRunId = '';
  sandboxFrame?: HTMLIFrameElement;
  labTimeout?: ReturnType<typeof setTimeout>;
  rubricAreas = ['Technical depth', 'Architecture & trade-offs', 'Communication', 'Leadership'];
  sessionComplete = false;
  taskCompletionDates = this.readLocal<Record<string,string>>('im-task-dates', {});
  questionVoice = false;
  retryAnswer = '';
  sessionAssessment: any;
  finishing = false;
  resumeBusy = false;
  backupPassphrase = '';
  backupBusy = false;
  backupError = '';
  diagramNodes: {id:number;label:string;x:number;y:number}[] = [];
  diagramEdges: {from:number;to:number}[] = [];
  selectedNode = 0;
  nodeLabel = '';
  diagramNote = '';
  modalReturnFocus: HTMLElement | null = null;
  onKeydown = (event: KeyboardEvent) => {
    if (this.accountMenuOpen && event.key === 'Escape') { event.preventDefault(); this.accountMenuOpen = false; document.querySelector<HTMLElement>('.user-switch')?.focus(); return; }
    if (this.mobileNavOpen && event.key === 'Escape') { event.preventDefault(); this.toggleNavigation(); return; }
    if (this.mobileNavOpen && event.key === 'Tab') { const elements = Array.from(document.querySelectorAll<HTMLElement>('.sidebar a[href],.sidebar button')).filter(element => element.offsetParent !== null); const first = elements[0], last = elements.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } return; }
    if(this.sessionStage==='closed')return;
    if(event.key==='Escape'){event.preventDefault();if(this.sessionStage!=='live')this.closeSession();else this.notify(this.sessionSource==='server'?'Use Finish & save to vault to keep your work.':'Use Finish temporary practice to review your answers. This practice is not saved.');return;}
    if(event.key==='Tab'){const modal=document.querySelector('.interview-modal');if(!modal)return;const elements=Array.from(modal.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],summary,[tabindex="0"]')).filter(element=>element.offsetParent!==null);const first=elements[0],last=elements[elements.length-1];if(!first)return;if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
  };
  onMessage = (event: MessageEvent) => this.receiveLabResult(event);
  onDocumentClick = (event: MouseEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.account-menu')) this.accountMenuOpen = false; };
  onVisibility = () => { if (document.hidden && this.sessionStage === 'live' && this.strictMode) this.recordIntegrity('tab_hidden', 'Candidate moved away from the interview tab.'); };
  readonly nav: { name: View; icon: string }[] = [
    { name: 'Today', icon: 'M3 10l9-7 9 7v10H3z M9 20v-7h6v7' },
    { name: 'Interviews', icon: 'M4 4h16v12H9l-5 4z M8 8h8 M8 12h5' },
    { name: 'Learning', icon: 'M3 4c4-1 7 0 9 2 2-2 5-3 9-2v15c-4-1-7 0-9 2-2-2-5-3-9-2z M12 6v15' },
    { name: 'Progress', icon: 'M4 20V10 M10 20V5 M16 20v-8 M22 20H2' },
    { name: 'Profile', icon: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-3a8 8 0 0 1 16 0v3' },
    { name: 'Connections', icon: 'M9 8V5h6v3 M3 8h18v13H3z M8 12v4 M16 12v4 M3 13h18' }
  ];
  view: View = 'Today';
  mobileNavOpen = false;
  accountMenuOpen = false;
  profile: Profile = { name: 'Mujthaba', role: 'Senior / Lead Angular Engineer', experience: 8, location: 'Kuala Lumpur, Malaysia', targetMarket: 'Malaysia & Germany', targetDate: '2027-04-01', weeklyHours: 5, focus: 'Angular architecture, full-stack systems, technical leadership', cvName: '', cvSize: 0 };
  private readonly initialProfile: Profile = {...this.profile};
  readonly rounds: Round[] = [
    { id: 'angular-architecture', title: 'Angular architecture', category: 'Technical', duration: 45, description: 'Make and defend architectural decisions for a growing Angular application.', questions: ['You inherit a large Angular application with slow releases and tightly coupled features. How would you assess the architecture and decide what to change first?', 'How would you define feature boundaries and manage shared state? Explain the trade-offs.', 'Your team proposes migrating every component to signals. How would you evaluate that decision and plan the rollout?', 'How would you measure whether your architectural changes improved delivery and user experience?'] },
    { id: 'system-design', title: 'Full-stack system design', category: 'System design', duration: 50, description: 'Design a reliable system, from the browser to the database.', questions: ['Design a collaborative interview scheduling platform used across multiple time zones. Start by clarifying requirements.', 'How would you model availability, prevent double bookings, and keep the UI responsive?', 'What are the likely failure modes, and how would you monitor and recover from them?', 'How would you scale the system while keeping the design maintainable for a small team?'] },
    { id: 'leadership', title: 'Leading an engineering team', category: 'Behavioural', duration: 30, description: 'Tell clear stories about decisions, influence, and team growth.', questions: ['Tell me about a time you led a difficult technical decision without having formal authority. What did you do and what changed?', 'What disagreement did you encounter, and how did you understand the other perspective?', 'How did you measure the outcome, and what would you do differently today?', 'How would you help a capable engineer who is struggling to communicate their ideas?'] },
    { id: 'javascript', title: 'JavaScript & browser fundamentals', category: 'Technical', duration: 35, description: 'Reason through async behaviour, performance, and browser internals.', questions: ['A page becomes unresponsive when filtering a large dataset as the user types. How would you diagnose and fix the issue?', 'Explain how the event loop and rendering pipeline influence your solution.', 'How would you test this behaviour and prevent performance regressions?', 'What trade-offs would you consider between web workers, server filtering, and virtualisation?'] }
  ];
  extraRounds: Round[] = [
    {id:'project',title:'Project deep dive',category:'Experience',duration:30,description:'Explain your contribution, hardest decisions, and defensible outcomes.',questions:['Choose a recent feature you personally owned. What problem did it solve and what exactly did you implement?','What was the hardest architectural choice, and what alternatives did you reject?','How did you verify the result? Separate measured evidence from assumptions.','What would you change if you were building it again?']},
    {id:'writing',title:'Technical writing',category:'Communication',duration:25,description:'Turn a complex technical choice into a clear design note.',questions:['Write a short design note for migrating a legacy reporting flow to HTML templates. Start with the constraints.','What alternatives would you compare, and why would you choose your proposal?','Describe the rollout, regression detection, and rollback plan.','Review your proposal for an engineer outside your team. What would you simplify?']},
    {id:'hr',title:'Recruiter & HR screen',category:'Career',duration:20,description:'Practise a focused introduction for KL and English-speaking Germany roles.',questions:['Walk me through your experience and why a senior Angular-first role is your next step.','What team environment and responsibilities help you do your best work?','How would you explain your target location and availability without making assumptions?','What questions would you ask to understand the role, hiring process, and expectations?']}
  ];
  get allRounds():Round[]{return [...this.rounds,...this.extraRounds];}
  tasks = [
    { id: 'signals', title: 'Signals, RxJS, and the right boundary', category: 'Angular', minutes: 30, detail: 'Explain when you would choose signals, Observables, or both. Write one practical example and one trade-off.', done: false },
    { id: 'story', title: 'Build one strong leadership story', category: 'Communication', minutes: 25, detail: 'Use situation, action, and result. Add a measurable outcome and practise explaining it in under three minutes.', done: false },
    { id: 'design', title: 'Design a resilient booking flow', category: 'System design', minutes: 45, detail: 'Sketch API boundaries, data model, conflict handling, and recovery. State the assumptions you would clarify first.', done: false }
  ];
  private readonly initialTasks = this.tasks.map(task=>({...task}));
  expandedTask = '';
  sessions: Session[] = [];
  activeInterviews: any[] = [];
  progressSaveTimer?: ReturnType<typeof setTimeout>;
  progressSaving = false;
  progressStatus = '';
  pausing = false;
  backend: 'checking' | 'online' | 'offline' = 'checking';
  backendMessage = 'Checking your local interview service…';
  configured = false;
  toast = '';
  toastTimer?: ReturnType<typeof setTimeout>;
  selectedRound = this.rounds[0];
  harness = 'codex';
  strictMode = true;
  sessionStage: 'closed' | 'prepare' | 'live' | 'debrief' = 'closed';
  sessionId = '';
  sessionSource: 'local' | 'server' = 'local';
  transcript: Turn[] = [];
  answer = '';
  sessionError = '';
  sessionBusy = false;
  sessionElapsed = 0;
  questionIndex = 0;
  lastSession?: Session;
  selectedHistory?: Session;
  timer?: ReturnType<typeof setInterval>;
  cameraStream?: MediaStream;
  cameraOn = false;
  cameraError = '';
  private cameraGeneration = 0;
  recognition: any;
  localSpeechReady=false;
  localSpeechMessage='';
  speechTranscribing=false;
  audioRecorder?:MediaRecorder;
  audioStream?:MediaStream;
  audioChunks:Blob[]=[];
  audioTimeout?:ReturnType<typeof setTimeout>;
  discardAudio=false;
  listening = false;
  speechStarting = false;
  speechError = '';
  private speechGeneration = 0;
  private readonly speechZone = inject(NgZone);
  speechSupported = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  profileSaving = false;
  pasteWarning = '';
  cvError = '';

  ngOnInit(): void {
    this.removeLegacyBrowserContent();
    window.addEventListener('message', this.onMessage);
    document.addEventListener('visibilitychange', this.onVisibility);
    document.addEventListener('keydown', this.onKeydown);
    document.addEventListener('click', this.onDocumentClick);
    void this.checkConnection();
  }
  ngOnDestroy(): void { window.removeEventListener('message', this.onMessage); document.removeEventListener('visibilitychange', this.onVisibility); document.removeEventListener('keydown', this.onKeydown); document.removeEventListener('click', this.onDocumentClick); this.sandboxFrame?.remove(); if (this.labTimeout) clearTimeout(this.labTimeout); this.stopMedia(); if (this.timer) clearInterval(this.timer); if (this.toastTimer) clearTimeout(this.toastTimer); if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer); }
  removeLegacyBrowserContent():void {try{const keys=Object.keys(localStorage).filter(key=>['im-profile','im-sessions','im-learning','im-task-dates'].includes(key)||['im-answer-','im-code-','im-native-','im-diagram-'].some(prefix=>key.startsWith(prefix)));for(const key of keys)localStorage.removeItem(key);}catch{}}
  readLocal<T>(key: string, fallback: T): T { return this.temporaryWork[key]??fallback; }
  saveLocal(key: string, value: unknown): void { if(!['im-profile','im-sessions','im-learning'].includes(key))this.temporaryWork[key]=value; }
  resetPrivateState():void {this.stopMedia();if(this.timer)clearInterval(this.timer);this.sandboxFrame?.remove();if(this.labTimeout)clearTimeout(this.labTimeout);this.profile={...this.initialProfile};this.backendProfile=undefined;this.sessions=[];this.activeInterviews=[];if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);this.progressSaving=false;this.progressStatus='';this.pausing=false;this.tasks=this.initialTasks.map(task=>({...task}));this.providers=[];this.curriculum=[];this.learningPlan=undefined;this.nativeLab=undefined;this.exercise=undefined;this.exerciseAnswer='';this.labCode='';this.nativeCode='';this.labResults=[];this.nativeResults=[];this.labBusy=false;this.nativeBusy=false;this.nativeError='';this.labError='';this.temporaryWork={};this.protectedTaskAnswers={};this.diagramNodes=[];this.diagramEdges=[];this.diagramNote='';this.nodeLabel='';this.selectedNode=0;this.selectedHistory=undefined;this.lastSession=undefined;this.transcript=[];this.answer='';this.retryAnswer='';this.sessionAssessment=undefined;this.sessionStage='closed';this.sessionError='';this.sessionId='';this.sessionBusy=false;this.finishing=false;this.resumeBusy=false;this.profileSaving=false;this.backupBusy=false;this.cvError='';this.backupPassphrase='';this.backupError='';this.configured=false;this.expandedTask='';this.taskCompletionDates={};try{localStorage.removeItem('im-task-dates');}catch{}}
  notify(message: string): void { this.toast = message; if (this.toastTimer) clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => this.toast = '', 4500); }
  go(view: View): void { const fromMobile = this.mobileNavOpen; this.accountMenuOpen = false; this.view = view; this.mobileNavOpen = false; this.selectedHistory = undefined; window.scrollTo(0, 0); if (fromMobile) setTimeout(() => { const heading = document.querySelector<HTMLElement>('.page h1'); heading?.setAttribute('tabindex', '-1'); heading?.focus({preventScroll: true}); }); }
  toggleNavigation(): void { this.accountMenuOpen = false; this.mobileNavOpen = !this.mobileNavOpen; setTimeout(() => document.querySelector<HTMLElement>(this.mobileNavOpen ? '.sidebar nav button' : '.mobile-menu')?.focus()); }
  onAccountFocusOut(event: FocusEvent): void { if (!(event.relatedTarget instanceof Node) || !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) this.accountMenuOpen = false; }
  openLearningTask(id: string): void { this.go('Learning'); const exercise = this.curriculum.find(item => item.id === id); const task = this.tasks.find(item => item.id === id) || (id === 'project-story' ? this.tasks.find(item => item.id === 'story') : undefined); if (exercise) this.openExercise(exercise); else if (task) this.openTask(task); }
  get initials(): string { return this.profile.name.split(' ').map(part => part[0]).join('').slice(0, 2) || 'ME'; }
  get totalMinutes(): number { return this.sessions.reduce((total, session) => total + session.minutes, 0); }
  get weekMinutes(): number { const cutoff = Date.now() - 7 * 86400000; return this.sessions.filter(s => new Date(s.date).getTime() > cutoff).reduce((total, session) => total + session.minutes, 0) + this.tasks.filter(t => t.done && new Date(this.taskCompletionDates[t.id] || 0).getTime() > cutoff).reduce((total, task) => total + task.minutes, 0); }
  get weekPercent(): number { return Math.min(100, Math.round(this.weekMinutes / (this.profile.weeklyHours * 60) * 100)); }
  get queuedTasks():typeof this.tasks{return [...this.tasks.filter(task=>!task.done),...this.tasks.filter(task=>task.done)].slice(0,5);}
  get completedTasks(): number { return this.tasks.filter(t => t.done).length; }
  get elapsedLabel(): string { return `${Math.floor(this.sessionElapsed / 60).toString().padStart(2, '0')}:${(this.sessionElapsed % 60).toString().padStart(2, '0')}`; }
  get candidateAnswers(): number { return this.transcript.filter(t => t.role === 'candidate').length; }
  get currentQuestion(): string { return [...this.transcript].reverse().find(t => t.role === 'interviewer')?.content || ''; }
  async request(path: string, options: RequestInit = {}): Promise<any> {
    const requestToken=this.accessToken;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), path.includes('/turn') ? 130000 : path.includes('/native-labs/run') ? 30000 : path.includes('/speech/transcribe') ? 110000 : 20000);
    try {
      const response = await fetch(this.api + path, { ...options, signal: controller.signal, headers: { 'Content-Type': 'application/json', ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}), ...options.headers } });
      const body = await response.json().catch(() => { throw new Error('The interview API is unavailable at this address. Use the local app for connected interviews.'); });
      if(requestToken && requestToken!==this.accessToken)throw new Error('The workspace was locked. This response was discarded.');
      if (!response.ok) { const error = new Error(body.error || body.message || `Service returned ${response.status}.`); (error as Error & {status?:number}).status = response.status; throw error; }
      return body;
    } finally { clearTimeout(timeout); }
  }
  get providerName(): string { return ({codex:'Codex',claude:'Claude Code',opencode:'OpenCode',antigravity:'Antigravity'} as Record<string,string>)[this.harness] || this.harness; }
  get hasAssessment(): boolean { return this.sessionAssessment?.status === 'assessed'; }
  get assessedSessions(): Session[] { return this.sessions.filter(session => session.assessment?.status === 'assessed'); }
  get latestAssessment(): any { return this.assessedSessions[0]?.assessment; }
  get selectedProviderReady(): boolean { return !!this.providers.find(provider => provider.id === this.harness)?.ready; }
  async checkConnection(): Promise<void> {
    const tokenAtCheck=this.accessToken;
    this.backend = 'checking';
    try {
      const health = await this.request('/api/health');
      if (health?.ok !== true) throw new Error('The local interview service did not return a valid health response.');
      this.backend = 'online';
      this.authConfig = await this.request('/api/config');
      this.backendMessage = 'Local service connected. Unlock your workspace to use your configured interview tools.';
      if (this.accessToken) await this.loadRemote();
      else if (this.authConfig.supabase) {
        const client = createClient(this.authConfig.supabase.url, this.authConfig.supabase.anonKey, {auth:{storage:sessionStorage,persistSession:true}});
        const {data} = await client.auth.getSession();
        if (data.session) { const auth = await this.request('/api/auth/github', { method:'POST', body:JSON.stringify({accessToken:data.session.access_token}) }); this.setAuth(auth.accessToken, 'GitHub account'); await this.loadRemote(); history.replaceState(null, '', location.pathname); }
      }
    } catch (error) { if(this.backend==='online'){if(!tokenAtCheck&&this.accessToken){this.clearAuthState();this.backendMessage='Local service connected, but sign-in could not load private data. Try unlocking again.';}else if(this.isAuthRejection(error)){this.clearAuthState();this.backendMessage='Local service connected. Your session expired; unlock your workspace again.';}else{this.backendMessage='Local service connected, but private data could not be refreshed. Your current session is still available; try checking the connection again.';}}else{this.backend='offline';this.backendMessage='Local service is unavailable. Browser practice is temporary and is not saved to the encrypted vault.';} }
  }
  private isAuthRejection(error: unknown): boolean { const status=(error as {status?:number})?.status; return status===401||status===403||/Service returned (401|403)\b/.test(this.errorText(error)); }
  private clearAuthState(): void { this.accessToken='';this.authLabel='';sessionStorage.removeItem('im-access-token');sessionStorage.removeItem('im-auth-label');this.resetPrivateState(); }
  setAuth(token: string, label: string): void { this.accessToken = token; this.authLabel = label; sessionStorage.setItem('im-access-token', token); sessionStorage.setItem('im-auth-label', label); }
  async signInLocal(): Promise<void> { const tokenBefore=this.accessToken; this.authBusy = true; this.authError = ''; let signedInHere=false; try { const auth = await this.request('/api/auth/local', {method:'POST',body:'{}'}); this.setAuth(auth.accessToken, 'Local owner'); signedInHere=true; await this.loadRemote(); this.notify('Local workspace unlocked on this computer.'); } catch(error) { if(signedInHere && this.accessToken!==tokenBefore)this.clearAuthState(); this.authError = this.errorText(error); } finally { this.authBusy = false; } }
  async signInGithub(): Promise<void> { if (!this.authConfig?.supabase) return; this.authBusy = true; try { const client = createClient(this.authConfig.supabase.url, this.authConfig.supabase.anonKey, {auth:{storage:sessionStorage,persistSession:true}}); const {error} = await client.auth.signInWithOAuth({provider:'github', options:{redirectTo:location.origin}}); if(error) throw error; } catch(error) { this.authError=this.errorText(error); this.authBusy=false; } }
  async signOut(): Promise<void> {const logout=this.request('/api/auth/logout',{method:'POST',body:'{}'}).catch(()=>{});this.clearAuthState();if(this.authConfig?.supabase){const client=createClient(this.authConfig.supabase.url,this.authConfig.supabase.anonKey,{auth:{storage:sessionStorage,persistSession:true}});void client.auth.signOut({scope:'local'});}this.go('Connections');this.backendMessage='Local service locked. Sign in to load your encrypted vault.';this.notify('Workspace locked. Personal data cleared from this page; the encrypted vault is unchanged.');await logout;}
  async loadRemote(): Promise<void> {
    const [profile, providers, interviews, tasks, curriculum] = await Promise.all([this.request('/api/profile'),this.request('/api/providers'),this.request('/api/interviews'),this.request('/api/tasks'),this.request('/api/curriculum')]);
    this.backendProfile = profile; this.profile = {...this.profile, name:profile.name,role:profile.role,experience:parseFloat(profile.experience)||0,location:profile.location||this.profile.location,targetMarket:profile.markets.join(' & '),targetDate:profile.targetDate,weeklyHours:profile.weeklyHours,focus:profile.goal,cvName:profile.resumeName||this.profile.cvName};
    this.providers=providers; this.configured=providers.some((provider:any)=>provider.ready); this.curriculum=curriculum;
    this.protectedTaskAnswers=Object.fromEntries(tasks.filter((task:any)=>task.answer).map((task:any)=>[task.id,task.answer]));
    this.tasks=tasks.map((task:any)=>({id:task.id,title:task.title,category:task.skill,minutes:task.durationMinutes,detail:task.instruction,done:task.completed}));
    this.activeInterviews=interviews.filter((item:any)=>item.status==='active');
    const local=this.sessions.filter(session=>session.source==='local'); this.sessions=[...interviews.filter((item:any)=>item.status==='completed').map((item:any)=>this.mapInterview(item)),...local].sort((a,b)=>b.date.localeCompare(a.date));

    const extras=await Promise.allSettled([this.request('/api/learning-plan'),this.request('/api/native-labs'),this.request('/api/speech')]);if(extras[0].status==='fulfilled')this.learningPlan=extras[0].value;if(extras[1].status==='fulfilled')this.nativeLab=extras[1].value;if(extras[2].status==='fulfilled'){this.localSpeechReady=extras[2].value.ready;this.localSpeechMessage=extras[2].value.message;}
    this.backendMessage=this.configured ? 'Local workspace unlocked. A CLI harness is ready for interviews.' : 'Local workspace unlocked. Sign in to a CLI harness on your computer to enable AI follow-ups.';
  }
  mapTranscript(interview:any): Turn[] { return interview.turns.flatMap((turn:any)=>[{role:'interviewer' as const,content:turn.question},...(turn.answer?[{role:'candidate' as const,content:turn.answer}]:[])]); }
  mapInterview(interview:any): Session { return {id:interview.id,title:({'project':'Project deep dive','technical':'Angular architecture','coding':'Live coding & debugging','writing':'Technical writing','design':'Full-stack system design','behavioral':'Leading an engineering team','hr':'Recruiter & HR screen'} as Record<string,string>)[interview.round] || interview.round,date:interview.createdAt,minutes:Math.max(1,Math.ceil((interview.elapsedSeconds??0)/60)),answers:interview.turns.filter((turn:any)=>turn.answer).length,strict:interview.mode==='exam',transcript:this.mapTranscript(interview),assessment:interview.assessment,source:'server',round:interview.round}; }
  roundType(): string { return ({'angular-architecture':'technical','system-design':'design','leadership':'behavioral','javascript':'coding','project':'project','writing':'writing','hr':'hr'} as Record<string,string>)[this.selectedRound.id]||'technical'; }
  typeForRound(round:Round):string{return ({'angular-architecture':'technical','system-design':'design','leadership':'behavioral','javascript':'coding','project':'project','writing':'writing','hr':'hr'} as Record<string,string>)[round.id]||'technical';}
  roundForType(type:string):Round{return this.allRounds.find(round=>this.typeForRound(round)===type)||this.rounds[0];}
  get interviewLoop():{round:Round;active:any;latest?:Session}[]{return ['project','technical','coding','writing','design','behavioral','hr'].map(type=>({round:this.roundForType(type),active:this.activeInterviews.find(interview=>interview.round===type),latest:this.sessions.find(session=>session.source==='server'&&session.round===type)}));}
  updateActive(interview:any):void{if(!interview?.id)return;this.activeInterviews=interview.status==='completed'?this.activeInterviews.filter(item=>item.id!==interview.id):[interview,...this.activeInterviews.filter(item=>item.id!==interview.id)];}
  startSessionTimer():void{if(this.timer)clearInterval(this.timer);this.timer=setInterval(()=>{this.sessionElapsed++;if(this.sessionElapsed%10===0&&!this.sessionBusy)void this.saveSessionProgress();},1000);}
  resumeInterview(raw:any):void{this.modalReturnFocus=document.activeElement as HTMLElement;this.selectedRound=this.roundForType(raw.round);this.harness=raw.provider;this.strictMode=raw.mode==='exam';this.sessionId=raw.id;this.sessionSource='server';this.transcript=this.mapTranscript(raw);this.answer=raw.draft||'';this.sessionElapsed=raw.elapsedSeconds||0;this.questionIndex=Math.max(0,raw.turns.length-1);this.sessionAssessment=raw.assessment;const last=raw.turns.at(-1);this.retryAnswer=last?.answer&&last.assessment?.status!=='assessed'?last.answer:'';this.sessionComplete=false;this.sessionBusy=false;this.sessionError=this.retryAnswer?'Your last answer is saved. Retry its assessment or finish this round.':'';this.progressStatus='Resumed from your encrypted vault.';this.cameraError='';this.sessionStage='live';this.startSessionTimer();setTimeout(()=>document.querySelector<HTMLElement>('.interview-modal .close-button')?.focus());}
  onAnswerChanged():void{if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);if(this.sessionSource==='server')this.progressSaveTimer=setTimeout(()=>void this.saveSessionProgress(),900);}
  async saveSessionProgress():Promise<boolean>{if(!this.accessToken||this.sessionSource!=='server'||this.sessionStage!=='live'||this.sessionBusy||this.sessionComplete||this.progressSaving)return false;const id=this.sessionId,token=this.accessToken;this.progressSaving=true;this.progressStatus='Saving draft and time…';try{const result=await this.request(`/api/interviews/${id}/save-progress`,{method:'POST',body:JSON.stringify({elapsedSeconds:this.sessionElapsed,draft:this.answer})});if(token!==this.accessToken||id!==this.sessionId||this.sessionBusy)return false;this.updateActive(result.interview);this.progressStatus='Draft and time saved to the encrypted vault.';return true;}catch(error){if(token===this.accessToken)this.progressStatus='Draft save unavailable. Keep this page open and try Save & pause again.';return false;}finally{if(token===this.accessToken)this.progressSaving=false;}}
  async pauseSession():Promise<void>{if(this.sessionBusy||this.pausing)return;this.pausing=true;const saved=await this.saveSessionProgress();this.pausing=false;if(saved){this.closeSession();this.notify('Round paused. Continue it from Interviews on another day.');}}
  openSession(round: Round = this.rounds[0]): void { this.modalReturnFocus=document.activeElement as HTMLElement;setTimeout(()=>document.querySelector<HTMLElement>('.interview-modal .close-button')?.focus());this.selectedRound = round; this.sessionStage = 'prepare'; this.sessionError = ''; this.cameraError = ''; }
  async startSession(): Promise<void> {
    const tokenAtStart=this.accessToken;
    this.sessionComplete=false;this.sessionBusy=true;this.sessionError='';this.transcript=[];this.answer='';this.retryAnswer='';this.sessionAssessment=undefined;this.questionIndex=0;this.sessionElapsed=0;this.sessionSource='local';this.sessionId=`local-${Date.now()}`;
    if(this.backend==='online' && this.accessToken && this.selectedProviderReady) {
      try { const interview=await this.request('/api/interviews',{method:'POST',body:JSON.stringify({provider:this.harness,round:this.roundType(),mode:this.strictMode?'exam':'learn',durationMinutes:this.selectedRound.duration})}); this.sessionId=interview.id;this.sessionSource='server';this.transcript=this.mapTranscript(interview);this.updateActive(interview); }
      catch(error) { if(tokenAtStart!==this.accessToken)return;this.sessionError=`Connected interview could not start: ${this.errorText(error)} Using temporary browser practice, not saved to the encrypted vault.`; }
    }
    if(tokenAtStart!==this.accessToken)return;
    if(!this.transcript.length) this.transcript=[{role:'interviewer',content:this.selectedRound.questions[0]}];
    this.sessionStage='live';this.sessionBusy=false;this.progressStatus=this.sessionSource==='server'?'Drafts and time save to your encrypted vault.':'';this.speakQuestion();this.startSessionTimer();
  }
  async sendAnswer(retry=false): Promise<void> {
    const tokenAtStart=this.accessToken;
    const content=(retry?this.retryAnswer:this.answer).trim();if(!content||this.sessionBusy||this.sessionComplete)return;
    if(!retry){this.transcript.push({role:'candidate',content});this.answer='';}this.sessionBusy=true;this.sessionError='';
    if(this.sessionSource==='server') {
      try { const result=await this.request(`/api/interviews/${encodeURIComponent(this.sessionId)}/turn`,{method:'POST',body:JSON.stringify({answer:content,elapsedSeconds:this.sessionElapsed})});this.updateActive(result.interview);this.transcript=this.mapTranscript(result.interview);this.questionIndex=Math.max(0,result.interview.turns.length-1);this.sessionAssessment=result.interview.assessment;this.retryAnswer=result.recoverableError?content:'';this.sessionError=result.recoverableError||'';if(result.interview.status==='completed'){this.sessionComplete=true;this.sessionError='The interview is complete. Finish and save to review the evidence.';} }
      catch(error){if(tokenAtStart!==this.accessToken)return;this.retryAnswer=content;this.sessionError=`Follow-up unavailable: ${this.errorText(error)} Your answer is retained. Retry the same answer or finish.`;}
    } else {this.questionIndex++;const next=this.selectedRound.questions[this.questionIndex];this.sessionComplete=!next;this.transcript.push({role:'interviewer',content:next||'That completes this practice round. Finish temporary practice to review your answers. This review is not saved to the encrypted vault.'});}
    this.sessionBusy=false;this.speakQuestion();
  }
  makeSession(): Session { return { id: this.sessionId, title: this.selectedRound.title, date: new Date().toISOString(), minutes: Math.max(1, Math.ceil(this.sessionElapsed / 60)), answers: this.candidateAnswers, strict: this.strictMode, transcript: [...this.transcript], source: this.sessionSource, assessment: this.sessionAssessment, round:this.roundType() }; }
  async finishSession(): Promise<void> {
    const tokenAtStart=this.accessToken;
    if(this.finishing||this.sessionBusy)return;this.finishing=true;if(this.timer)clearInterval(this.timer);this.stopMedia();
    let session=this.makeSession();
    if(this.sessionSource==='server')try{const saved=await this.request(`/api/interviews/${this.sessionId}/complete`,{method:'POST',body:JSON.stringify({elapsedSeconds:this.sessionElapsed})});session={...this.mapInterview(saved),minutes:session.minutes};this.updateActive(saved);}catch{if(tokenAtStart!==this.accessToken)return;try{const current=await this.request(`/api/interviews/${this.sessionId}`);if(current.status!=='completed')throw new Error('Interview is still active.');session={...this.mapInterview(current),minutes:session.minutes};this.updateActive(current);}catch{this.finishing=false;this.sessionError='The service could not finish this round. Your answers are retained. Try finishing again when the service is available.';this.startSessionTimer();return;}}
    if(tokenAtStart!==this.accessToken)return;
    if(this.answer.trim()){session.transcript.push({role:'candidate',content:'[Temporary unsubmitted draft; not saved to vault] '+this.answer.trim()});this.answer='';}
    this.sessions=[session,...this.sessions.filter(item=>item.id!==session.id)];this.lastSession=session;this.sessionStage='debrief';this.finishing=false;
    if(session.source==='server')void this.loadRemote().catch(()=>this.notify('Interview saved. Recheck the connection to refresh your learning plan.'));
  }
  closeSession(): void { if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);this.sessionStage = 'closed';setTimeout(()=>this.modalReturnFocus?.focus()); this.stopMedia(); if (this.timer) clearInterval(this.timer); }
  async toggleCamera(): Promise<void> {
    if (this.cameraOn) { this.cameraGeneration++; this.cameraStream?.getTracks().forEach(track => track.stop()); this.cameraStream = undefined; this.cameraOn = false; return; }
    this.cameraError = '';
    const generation=++this.cameraGeneration, sessionId=this.sessionId;
    try { const stream=await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }); if(generation!==this.cameraGeneration||this.sessionStage!=='live'||sessionId!==this.sessionId){stream.getTracks().forEach(track=>track.stop());return;} this.cameraStream = stream; this.cameraOn = true; setTimeout(() => { if (this.cameraOn && this.cameraStream===stream && this.cameraPreview) { this.cameraPreview.nativeElement.srcObject = stream; void this.cameraPreview.nativeElement.play(); } }); }
    catch { if(generation===this.cameraGeneration&&this.sessionStage==='live'&&sessionId===this.sessionId)this.cameraError = 'Camera access was not granted. You can continue with voice or text.'; }
  }
  async toggleSpeech(): Promise<void> {
    if (this.speechStarting || this.speechTranscribing) return;
    if (this.audioRecorder?.state === 'recording') { this.audioRecorder.stop(); return; }
    if (this.recognition) { this.recognition.stop(); return; }
    if (this.sessionStage !== 'live' || this.sessionBusy || this.sessionComplete || this.retryAnswer) return;
    this.speechError = '';
    this.speechStarting = true;
    const generation = ++this.speechGeneration;
    try {
      // Local speech can become ready after the workspace was loaded (for example after setup:speech).
      if (this.accessToken) {
        try {
          const status = await this.request('/api/speech');
          if (generation !== this.speechGeneration) return;
          this.localSpeechReady = status.ready === true;
          this.localSpeechMessage = status.message;
        } catch { if (generation === this.speechGeneration) this.localSpeechReady = false; }
      } else this.localSpeechReady = false;
      if (generation !== this.speechGeneration) return;
      window.speechSynthesis?.cancel();
      if (this.localSpeechReady) { await this.toggleLocalSpeech(); return; }
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognition) { this.speechError = 'Speech recognition is unavailable in this browser. Sign in to the local workspace in Connections to use local Whisper dictation, or type your answer.'; return; }
      const recognition = new SpeechRecognition();
      this.recognition = recognition;
      recognition.lang = 'en-US'; recognition.continuous = true; recognition.interimResults = false;
      const active = () => generation === this.speechGeneration && this.recognition === recognition;
      recognition.onresult = (event: any) => this.speechZone.run(() => {
        if (!active() || this.sessionStage !== 'live' || this.sessionBusy || this.sessionComplete || this.retryAnswer) return;
        for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i].isFinal) this.answer += (this.answer ? ' ' : '') + event.results[i][0].transcript;
        this.onAnswerChanged();
      });
      recognition.onend = () => this.speechZone.run(() => { if (active()) { this.listening = false; this.recognition = undefined; } });
      recognition.onerror = (event: { error: string }) => this.speechZone.run(() => {
        if (!active()) return;
        this.listening = false;
        if (event.error !== 'aborted') this.speechError = this.speechFailure(event.error);
      });
      recognition.start(); this.listening = true;
    } catch (error) {
      if (generation === this.speechGeneration) {
        this.recognition = undefined;
        this.listening = false;
        this.speechError = this.speechFailure(error instanceof Error ? error.name : 'unknown');
      }
    } finally { if (generation === this.speechGeneration) this.speechStarting = false; }
  }
  speechFailure(code: string): string {
    const local = this.accessToken
      ? 'Check private voice dictation in Connections to use local Whisper instead.'
      : 'In Connections, sign in as local owner to use local Whisper instead.';
    switch (code) {
      case 'network': return `The browser speech service could not be reached (network). Microphone permission alone does not make that service available. ${local}`;
      case 'service-not-allowed': return `This browser does not allow its speech recognition service (service-not-allowed). ${local}`;
      case 'not-allowed': case 'NotAllowedError': case 'SecurityError': return 'Microphone or speech access was blocked. Check this site’s microphone permission and your operating system’s microphone access for this browser, then try again.';
      case 'audio-capture': case 'NotFoundError': case 'NotReadableError': return 'The microphone could not capture audio. Check your input device and whether another app is using it, then try again.';
      case 'no-speech': return 'No speech was detected. Check your microphone input level, then click the microphone and try speaking again.';
      case 'language-not-supported': return `English speech recognition is unavailable in this browser. ${local}`;
      default: return `Speech recognition could not start or continue. ${local} You can also type your answer.`;
    }
  }
  async toggleLocalSpeech(): Promise<void> {
    if (this.speechTranscribing) return;
    if (this.audioRecorder?.state === 'recording') { this.audioRecorder.stop(); return; }
    const generation = this.speechGeneration, token = this.accessToken, sessionId = this.sessionId;
    const active = () => generation === this.speechGeneration && token === this.accessToken && sessionId === this.sessionId && this.sessionStage === 'live';
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        this.speechError = 'Local audio recording is unavailable in this browser. Open the app on localhost or HTTPS in a browser with microphone recording support.';
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (!active()) { stream.getTracks().forEach(track => track.stop()); return; }
      this.discardAudio = false;
      this.audioStream = stream;
      const recorder = new MediaRecorder(stream), chunks: Blob[] = [];
      this.audioRecorder = recorder;
      let failed = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const release = () => { stream?.getTracks().forEach(track => track.stop()); if (timeout) clearTimeout(timeout); };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => this.speechZone.run(() => {
        failed = true; release();
        if (active()) { this.listening = false; this.speechError = 'Audio recording failed. Check your microphone input and try again.'; }
        if (recorder.state !== 'inactive') recorder.stop();
      });
      recorder.onstop = () => this.speechZone.run(() => {
        release();
        if (!active()) return;
        this.listening = false;
        if (failed || this.discardAudio) return;
        void (async () => {
          this.speechTranscribing = true;
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            if (!blob.size) { this.speechError = 'No audio was recorded. Check your microphone input and try again.'; return; }
            const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Audio could not be read.')); reader.readAsDataURL(blob); });
            if (!active()) return;
            const result = await this.request('/api/speech/transcribe', { method: 'POST', body: JSON.stringify({ base64 }) });
            if (active()) {
              if (result.text?.trim()) { this.answer += (this.answer ? ' ' : '') + result.text; this.onAnswerChanged(); }
              else this.speechError = 'No speech was detected. Check your microphone input and try again.';
            }
          } catch (error) { if (active()) this.speechError = this.errorText(error); }
          finally { if (active()) this.speechTranscribing = false; }
        })();
      });
      recorder.start(); this.listening = true;
      this.audioTimeout = timeout = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 60000);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (active()) { this.listening = false; this.speechError = this.speechFailure(error instanceof Error ? error.name : 'unknown'); }
    }
  }
  stopMedia(): void {
    this.speechGeneration++; this.cameraGeneration++; this.speechStarting = false; this.speechTranscribing = false; this.speechError = '';
    this.discardAudio = true;
    if (this.audioTimeout) clearTimeout(this.audioTimeout);
    if (this.audioRecorder?.state === 'recording') this.audioRecorder.stop();
    this.audioStream?.getTracks().forEach(track => track.stop()); this.audioStream = undefined; this.audioChunks = [];
    const recognition = this.recognition; this.recognition = undefined; recognition?.abort();
    window.speechSynthesis?.cancel(); this.cameraStream?.getTracks().forEach(track => track.stop()); this.cameraStream = undefined; this.cameraOn = false; this.listening = false;
  }
  preventPaste(event: ClipboardEvent): void { if (this.strictMode) { event.preventDefault(); this.pasteWarning = 'Paste is disabled in strict mode. Use your own words.'; this.recordIntegrity('paste_blocked','A paste attempt was blocked.'); setTimeout(() => this.pasteWarning = '', 4000); } }
  toggleTask(task: typeof this.tasks[number]): void { task.done = !task.done; if(task.done)this.taskCompletionDates[task.id]=new Date().toISOString();else delete this.taskCompletionDates[task.id];this.saveLocal('im-task-dates',this.taskCompletionDates); if(this.accessToken)void this.request(`/api/tasks/${task.id}`,{method:'PUT',body:JSON.stringify({completed:task.done})}).catch(()=>this.notify('Task change is temporary. The encrypted vault could not be updated.')); }
  async saveProfile(): Promise<void> {
    this.profile.weeklyHours = Math.min(40, Math.max(1, Number(this.profile.weeklyHours) || 5)); this.profileSaving = true;
    try { if (this.backend === 'online' && this.accessToken) { this.backendProfile={...(this.backendProfile||{employer:'',stack:['Angular','TypeScript'],gaps:[],projects:[]}),name:this.profile.name,role:this.profile.role,experience:String(this.profile.experience)+' years',location:this.profile.location,markets:this.profile.targetMarket.split('&').map(s=>s.trim()),goal:this.profile.focus,targetDate:this.profile.targetDate,weeklyHours:this.profile.weeklyHours,confirmed:true}; await this.request('/api/profile', { method: 'PUT', body: JSON.stringify(this.backendProfile) }); } this.notify(this.accessToken ? 'Profile confirmed and saved to the encrypted vault.' : 'Profile changes are temporary and are not saved to the encrypted vault.'); }
    catch { this.notify('Profile changes are temporary. The encrypted vault could not be updated.'); }
    finally { this.profileSaving = false; }
  }
  async uploadCv(event: Event): Promise<void> {
    const input=event.target as HTMLInputElement;const file=input.files?.[0];this.cvError='';if(!file)return;
    if(!/\.(pdf|txt)$/i.test(file.name)){this.cvError='Choose a PDF or text file.';input.value='';return;}if(file.size>5*1024*1024){this.cvError='Choose a file smaller than 5 MB.';input.value='';return;}
    this.profile.cvName=file.name;this.profile.cvSize=file.size;
    if(!this.accessToken){this.notify('Filename is temporary. Unlock the service to extract and save CV text to the encrypted vault.');return;}
    this.resumeBusy=true;try{const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('File could not be read.'));reader.readAsDataURL(file);});const result=await this.request('/api/resume',{method:'POST',body:JSON.stringify({name:file.name,base64})});this.backendProfile={...this.backendProfile,resumeName:result.name,resumeText:result.text,confirmed:false};this.notify('CV text extracted. Review it and confirm your profile.');}catch(error){this.cvError=this.errorText(error);}finally{this.resumeBusy=false;}
  }
  async cancelAssessment():Promise<void>{if(this.sessionSource!=='server'||this.cancelBusy)return;this.cancelBusy=true;try{const result=await this.request(`/api/interviews/${this.sessionId}/cancel`,{method:'POST',body:'{}'});if(result.interview){this.transcript=this.mapTranscript(result.interview);this.retryAnswer=[...this.transcript].reverse().find(turn=>turn.role==='candidate')?.content||'';}this.sessionError=result.cancelled?'Assessment cancelled. Your answer is saved; retry or finish.':'No active assessment to cancel.';}catch(error){this.sessionError=this.errorText(error);}finally{this.cancelBusy=false;}}
  async runNativeLab():Promise<void>{if(!this.exercise||this.nativeBusy)return;this.nativeBusy=true;this.nativeError='';this.nativeResults=[];this.saveLocal(`im-native-${this.exercise.id}`,this.nativeCode);try{const result=await this.request('/api/native-labs/run',{method:'POST',body:JSON.stringify({exerciseId:this.exercise.id,code:this.nativeCode})});this.nativeResults=result.results||[];this.nativeError=result.error||'';}catch(error){this.nativeError=this.errorText(error);}finally{this.nativeBusy=false;}}
  async checkProvider(id:string):Promise<void>{this.checkingProvider=id;try{const status=await this.request(`/api/providers/${id}/check`,{method:'POST',body:'{}'});this.providers=this.providers.map(provider=>provider.id===id?status:provider);this.configured=this.providers.some(provider=>provider.ready);this.notify(status.message);}catch(error){this.notify(this.errorText(error));}finally{this.checkingProvider='';}}
  speakQuestion():void{if(!this.questionVoice||!('speechSynthesis' in window))return;window.speechSynthesis.cancel();const voice=window.speechSynthesis.getVoices().find(voice=>voice.localService&&voice.lang.startsWith('en'));if(!voice){this.questionVoice=false;this.notify('No local English voice is available on this device. You can read the question onscreen.');return;}const speech=new SpeechSynthesisUtterance(this.currentQuestion);speech.voice=voice;speech.lang='en-GB';speech.rate=.95;window.speechSynthesis.speak(speech);}
  toggleQuestionVoice():void{this.questionVoice=!this.questionVoice;if(this.questionVoice)this.speakQuestion();else window.speechSynthesis?.cancel();}
  recordIntegrity(type:string,detail:string):void { if(this.sessionSource==='server')void this.request(`/api/interviews/${this.sessionId}/integrity`,{method:'POST',body:JSON.stringify({type,detail})}).catch(()=>{}); }
  openExercise(exercise:any):void {exercise={...exercise,...this.curriculum.find(item=>item.id===exercise.id)};this.exercise=exercise;let saved:any;try{const parsed=JSON.parse(this.protectedTaskAnswers[exercise.id]||'null');if(parsed?.format==='interview-master-work-v1')saved=parsed;}catch{}this.nativeCode=saved?.nativeCode??this.readLocal(`im-native-${exercise.id}`,this.nativeLab?.exercises?.[exercise.id]?.starterCode||'');this.nativeError='';this.nativeResults=[];this.exerciseAnswer=saved?.answer??this.readLocal(`im-answer-${exercise.id}`,this.protectedTaskAnswers[exercise.id]||'');this.labCode=saved?.code??this.readLocal(`im-code-${exercise.id}`,exercise.starterCode||'');this.labResults=[];this.labError='';const diagram=saved?.diagram??this.readLocal<any>(`im-diagram-${exercise.id}`,{nodes:[],edges:[],note:''});this.diagramNodes=diagram.nodes;this.diagramEdges=diagram.edges;this.diagramNote=diagram.note;this.selectedNode=0;}
  openTask(task:typeof this.tasks[number]):void {this.openExercise({id:task.id,title:task.title,skill:task.category,prompt:task.detail,deliverable:'Show your work, explain the trade-offs, and describe how you verified it.',rubric:['Address the assigned exercise directly.','Use a concrete example and evidence from your work.','Explain what you would test or improve next.']});}
  async saveExercise():Promise<void> {if(!this.exercise)return;const id=this.exercise.id;this.saveLocal(`im-answer-${id}`,this.exerciseAnswer);this.saveLocal(`im-code-${id}`,this.labCode);this.saveLocal(`im-native-${id}`,this.nativeCode);this.saveDiagram();if(!this.accessToken){this.notify('Work retained temporarily on this page; it is not saved to the encrypted vault.');return;}const answer=JSON.stringify({format:'interview-master-work-v1',answer:this.exerciseAnswer,code:this.labCode,nativeCode:this.nativeCode,diagram:{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote}});if(answer.length>18000){this.notify('Work exceeds the 18,000-character save limit. Shorten it before saving to the encrypted vault.');return;}try{await this.request(`/api/tasks/${id}`,{method:'PUT',body:JSON.stringify({answer})});this.protectedTaskAnswers[id]=answer;this.notify('Your work is saved to the encrypted vault.');}catch(error){this.notify('Work is temporary. The encrypted vault could not be updated.');}}
  addNode():void {if(this.diagramNodes.length>=12){this.notify('Keep this sketch focused: up to 12 components. Describe further detail in the notes.');return;}const label=this.nodeLabel.trim();if(!label)return;const index=this.diagramNodes.length;this.diagramNodes.push({id:Date.now()+this.diagramNodes.length,label,x:25+(index%3)*190,y:25+Math.floor(index/3)*105});this.nodeLabel='';this.saveDiagram();}
  chooseNode(id:number):void {if(this.selectedNode&&this.selectedNode!==id){if(!this.diagramEdges.some(e=>e.from===this.selectedNode&&e.to===id))this.diagramEdges.push({from:this.selectedNode,to:id});this.selectedNode=0;this.saveDiagram();}else this.selectedNode=this.selectedNode===id?0:id;}
  removeNode():void {if(!this.selectedNode)return;this.diagramNodes=this.diagramNodes.filter(node=>node.id!==this.selectedNode);this.diagramEdges=this.diagramEdges.filter(edge=>edge.from!==this.selectedNode&&edge.to!==this.selectedNode);this.selectedNode=0;this.saveDiagram();}
  nodePosition(id:number,axis:'x'|'y'):number{return this.diagramNodes.find(node=>node.id===id)?.[axis]||0;}
  saveDiagram():void {if(this.exercise)this.saveLocal(`im-diagram-${this.exercise.id}`,{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote});}
  async runLab():Promise<void>{if(!this.exercise?.hasTests||this.labBusy)return;this.labBusy=true;this.labError='';this.labResults=[];this.saveLocal(`im-code-${this.exercise.id}`,this.labCode);try{const prepared=await this.request('/api/labs/prepare',{method:'POST',body:JSON.stringify({exerciseId:this.exercise.id,code:this.labCode})});this.sandboxFrame?.remove();const frame=document.createElement('iframe');frame.sandbox.add('allow-scripts');frame.hidden=true;frame.src='/sandbox.html';this.sandboxFrame=frame;this.labRunId=crypto.randomUUID();frame.onload=()=>frame.contentWindow?.postMessage({channel:'interview-master-lab',id:this.labRunId,code:prepared.code,tests:prepared.tests},'*');document.body.appendChild(frame);this.labTimeout=setTimeout(()=>{this.labBusy=false;this.labError='Execution exceeded the time limit. Check for infinite loops.';frame.remove();},(prepared.timeoutMs||3000)+1500);}catch(error){this.labError=this.errorText(error);this.labBusy=false;}}
  receiveLabResult(event:MessageEvent):void{if(!this.sandboxFrame||event.source!==this.sandboxFrame.contentWindow||event.data?.channel!=='interview-master-lab'||event.data.id!==this.labRunId)return;if(this.labTimeout)clearTimeout(this.labTimeout);this.labBusy=false;this.labResults=event.data.results||[];this.labError=event.data.error||'';this.sandboxFrame.remove();}
  async exportBackup():Promise<void>{if(this.backupPassphrase.length<12){this.backupError='Use a passphrase of at least 12 characters.';return;}this.backupBusy=true;this.backupError='';try{const backup=await this.request('/api/export',{method:'POST',body:JSON.stringify({passphrase:this.backupPassphrase})});const url=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='interview-master-backup.encrypted.json';a.click();URL.revokeObjectURL(url);this.backupPassphrase='';this.notify('Encrypted backup downloaded. Keep the passphrase separately.');}catch(error){this.backupError=this.errorText(error);}finally{this.backupBusy=false;}}
  async importBackup(event:Event):Promise<void>{const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;if(this.backupPassphrase.length<12){this.backupError='Enter your backup passphrase first.';return;}this.backupBusy=true;this.backupError='';try{const backup=JSON.parse(await file.text());await this.request('/api/import',{method:'POST',body:JSON.stringify({passphrase:this.backupPassphrase,backup})});await this.loadRemote();this.backupPassphrase='';this.notify('Backup restored to your local workspace.');}catch(error){this.backupError=this.errorText(error);}finally{this.backupBusy=false;}}
  formatDate(date: string): string { return new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }
  errorText(error: unknown): string { return error instanceof Error ? error.message : 'The service could not be reached.'; }
}
