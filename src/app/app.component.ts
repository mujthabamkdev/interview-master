import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, inject, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { createClient } from '@supabase/supabase-js';

type View = 'Today' | 'Interviews' | 'Learning' | 'Progress' | 'Profile' | 'Connections';
interface Profile { name: string; role: string; experience: number | string; location: string; targetMarket: string; targetDate: string; weeklyHours: number | string; focus: string; cvName: string; cvSize: number; }
interface Round { id: string; title: string; category: string; duration: number; description: string; }
interface Turn { role: 'interviewer' | 'candidate'; content: string; }
interface Session { id: string; title: string; date: string; minutes: number; answers: number; strict: boolean; transcript: Turn[]; assessment?: any; source: 'server'; round?: string; turns?: any[]; }

@Component({ selector: 'app-root', standalone: true, changeDetection: ChangeDetectionStrategy.Eager, imports: [CommonModule, FormsModule], templateUrl: './app.component.html', styleUrls: ['./app.component.css', './workspace-theme.css'] })
export class AppComponent implements OnInit, OnDestroy {
  @ViewChild('cameraPreview') cameraPreview?: ElementRef<HTMLVideoElement>;
  readonly api = typeof window !== 'undefined' ? String((window as any).__INTERVIEW_API_BASE__ || '').replace(/\/$/, '') : '';
  get serviceAddress(): string { return this.api || (location.hostname === '127.0.0.1' && location.port === '4200' ? 'http://127.0.0.1:4317' : location.origin); }
  accessToken = sessionStorage.getItem('im-access-token') || '';
  workspaceReady = false;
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
  practice: any;
  rolePacks: any[] = [];
  activeLesson: any;
  diagnosticState: any;
  diagnosticSession: any;
  activeCheck: any;
  checkAnswer = '';
  checkAssistance = 'unknown';
  checkTranscription = 'clear';
  checkBusy = false;
  checkError = '';
  checkHelp: any;
  checkScaffolding = '';
  checkCorrection = false;

  get exerciseArtifacts():any[]{return (this.practice?.artifacts||[]).filter((item:any)=>item.taskId===this.exercise?.id).sort((a:any,b:any)=>b.revision-a.revision);}
  practiceBusy = false;
  practiceError = '';
  deliveryReview: any;
  transcriptCorrection: Record<string,string> = {};
  artifactStatus = '';
  showBacklog = false;
  storyDraft = {title:'', situation:'', action:'', ownership:'', tradeoffs:'', outcome:'', competencies:[] as string[], sourceQuote:'', confirmed:false};
  storyCompetencies = '';
  outcomeDraft = {competencyId:'',phase:'practice',activeMinutes:0,assistance:'unknown',itemId:'',note:''};
  coachDictating = false;
  coachSpeechStarting = false;
  coachTranscribing = false;
  coachSpeechError = '';
  private coachRecorder?: MediaRecorder;
  private coachStream?: MediaStream;
  private coachSpeechGeneration = 0;
  private coachSpeechTimeout?: ReturnType<typeof setTimeout>;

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
  private labCodeAtRun = '';
  private nativeCodeAtRun = '';
  private labEvidence?: {artifactId:string;testVersion:string};
  onLabCodeChanged():void{this.labResults=[];this.labError='';this.artifactStatus='Code changed. Run the checks again for this revision.';}
  onNativeCodeChanged():void{this.nativeResults=[];this.nativeError='';this.artifactStatus='Code changed. Run the checks again for this revision.';}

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
    if(event.key==='Escape'){event.preventDefault();if(this.sessionStage!=='live')this.closeSession();else this.notify('Use Finish & save to vault to keep your work.');return;}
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
  profile: Profile = { name: '', role: '', experience: '', location: '', targetMarket: '', targetDate: '', weeklyHours: '', focus: '', cvName: '', cvSize: 0 };
  private readonly initialProfile: Profile = {...this.profile};
  readonly rounds: Round[] = [
    { id: 'angular-architecture', title: 'Technical interview', category: 'Technical', duration: 45, description: 'Explore technical decisions relevant to your saved experience and target role.' },
    { id: 'system-design', title: 'Full-stack system design', category: 'System design', duration: 50, description: 'Design a reliable system, from the browser to the database.' },
    { id: 'leadership', title: 'Leading an engineering team', category: 'Behavioural', duration: 30, description: 'Tell clear stories about decisions, influence, and team growth.' },
    { id: 'javascript', title: 'JavaScript & browser fundamentals', category: 'Technical', duration: 35, description: 'Reason through async behaviour, performance, and browser internals.' }
  ];
  extraRounds: Round[] = [
    {id:'project',title:'Project deep dive',category:'Experience',duration:30,description:'Explain your contribution, hardest decisions, and defensible outcomes.'},
    {id:'writing',title:'Technical writing',category:'Communication',duration:25,description:'Turn a complex technical choice into a clear design note.'},
    {id:'hr',title:'Recruiter & HR screen',category:'Career',duration:20,description:'Practise a focused introduction for your target role and markets.'}
  ];
  get allRounds():Round[]{return [...this.rounds,...this.extraRounds];}
  tasks: {id:string;title:string;category:string;minutes:number;detail:string;done:boolean}[] = [];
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
  interviewSettings = {stage:'technical',persona:'neutral',pressure:'standard'};
  coachSpeaking = false;
  sessionStage: 'closed' | 'prepare' | 'live' | 'debrief' = 'closed';
  sessionId = '';
  sessionSource: 'server' = 'server';
  transcript: Turn[] = [];
  answer = '';
  sessionError = '';
  sessionBusy = false;
  private sessionStartGeneration = 0;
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
  localSpeechDestination: 'companion'|'hosted'|'browser-service'|'unknown' = 'unknown';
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
  private pendingAudioPromise: Promise<void> = Promise.resolve();
  private speechTranscribeController?: AbortController;
  questionSpeaking = false;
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
  ngOnDestroy(): void { window.removeEventListener('message', this.onMessage); document.removeEventListener('visibilitychange', this.onVisibility); document.removeEventListener('keydown', this.onKeydown); document.removeEventListener('click', this.onDocumentClick); this.sandboxFrame?.remove(); if (this.labTimeout) clearTimeout(this.labTimeout); this.stopMedia(); this.stopCoachDictation(true); if (this.timer) clearInterval(this.timer); if (this.toastTimer) clearTimeout(this.toastTimer); if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer); }
  removeLegacyBrowserContent():void {try{const keys=Object.keys(localStorage).filter(key=>['im-profile','im-sessions','im-learning','im-task-dates'].includes(key)||['im-answer-','im-code-','im-native-','im-diagram-'].some(prefix=>key.startsWith(prefix)));for(const key of keys)localStorage.removeItem(key);}catch{}}
  readLocal<T>(key: string, fallback: T): T { return this.temporaryWork[key]??fallback; }
  saveLocal(key: string, value: unknown): void { if(!['im-profile','im-sessions','im-learning'].includes(key))this.temporaryWork[key]=value; }
  resetPrivateState():void {this.stopMedia();this.stopCoachDictation(true);this.coachSpeaking=false;this.interviewSettings={stage:'technical',persona:'neutral',pressure:'standard'};this.practice=undefined;this.deliveryReview=undefined;this.transcriptCorrection={};this.outcomeDraft={competencyId:'',phase:'practice',activeMinutes:0,assistance:'unknown',itemId:'',note:''};this.rolePacks=[];this.activeLesson=undefined;this.diagnosticState=undefined;this.diagnosticSession=undefined;this.activeCheck=undefined;this.checkAnswer='';this.checkAssistance='unknown';this.checkTranscription='clear';this.checkBusy=false;this.checkError='';this.checkHelp=undefined;this.checkScaffolding='';this.checkCorrection=false;this.practiceError='';this.artifactStatus='';this.showBacklog=false;this.storyDraft={title:'',situation:'',action:'',ownership:'',tradeoffs:'',outcome:'',competencies:[],sourceQuote:'',confirmed:false};this.storyCompetencies='';if(this.timer)clearInterval(this.timer);this.sandboxFrame?.remove();if(this.labTimeout)clearTimeout(this.labTimeout);this.profile={...this.initialProfile};this.backendProfile=undefined;this.coachMessages=[];this.coachInput='';this.coachError='';this.coachRetryMessage='';this.coachRequestId='';this.coachRequestMessage='';this.coachRequestProvider='';this.coachBusy=false;this.profileSuggestions=undefined;this.profileError='';this.finishDraftWarning=false;this.sessions=[];this.activeInterviews=[];if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);this.progressSaving=false;this.progressStatus='';this.pausing=false;this.tasks=this.initialTasks.map(task=>({...task}));this.providers=[];this.curriculum=[];this.learningPlan=undefined;this.nativeLab=undefined;this.exercise=undefined;this.exerciseAnswer='';this.labCode='';this.nativeCode='';this.labResults=[];this.nativeResults=[];this.labBusy=false;this.nativeBusy=false;this.nativeError='';this.labError='';this.temporaryWork={};this.protectedTaskAnswers={};this.diagramNodes=[];this.diagramEdges=[];this.diagramNote='';this.nodeLabel='';this.selectedNode=0;this.selectedHistory=undefined;this.lastSession=undefined;this.transcript=[];this.answer='';this.retryAnswer='';this.sessionAssessment=undefined;this.sessionStage='closed';this.sessionError='';this.sessionId='';this.sessionBusy=false;this.finishing=false;this.resumeBusy=false;this.profileSaving=false;this.backupBusy=false;this.cvError='';this.backupPassphrase='';this.backupError='';this.configured=false;this.expandedTask='';this.taskCompletionDates={};try{localStorage.removeItem('im-task-dates');}catch{}}
  notify(message: string): void { this.toast = message; if (this.toastTimer) clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => this.toast = '', 4500); }
  go(view: View): void { if(view!=='Learning'){this.stopCoachDictation(true);if(this.coachSpeaking){window.speechSynthesis?.cancel();this.coachSpeaking=false;}}const viewChanged = this.view !== view; const fromMobile = this.mobileNavOpen; this.accountMenuOpen = false; this.view = view; this.mobileNavOpen = false; this.selectedHistory = undefined; window.scrollTo(0, 0); if (viewChanged || fromMobile) setTimeout(() => { const heading = document.querySelector<HTMLElement>('.page h1'); heading?.setAttribute('tabindex', '-1'); heading?.focus({preventScroll: true}); }); }
  toggleNavigation(): void { this.accountMenuOpen = false; this.mobileNavOpen = !this.mobileNavOpen; setTimeout(() => document.querySelector<HTMLElement>(this.mobileNavOpen ? '.sidebar nav button' : '.mobile-menu')?.focus()); }
  onAccountFocusOut(event: FocusEvent): void { if (!(event.relatedTarget instanceof Node) || !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) this.accountMenuOpen = false; }
  openLearningTask(id: string): void { this.go('Learning'); const exercise = this.curriculum.find(item => item.id === id); const task = this.tasks.find(item => item.id === id) || (id === 'project-story' ? this.tasks.find(item => item.id === 'story') : undefined); if (exercise) this.openExercise(exercise); else if (task) this.openTask(task); }
  get initials(): string { return this.accessToken ? this.profile.name.split(' ').map(part => part[0]).join('').slice(0, 2) || 'ME' : 'G'; }
  get totalMinutes(): number { return this.sessions.reduce((total, session) => total + session.minutes, 0); }
  get weekMinutes(): number { const cutoff = Date.now() - 7 * 86400000; return this.sessions.filter(s => new Date(s.date).getTime() > cutoff).reduce((total, session) => total + session.minutes, 0) + this.tasks.filter(t => t.done && new Date(this.taskCompletionDates[t.id] || 0).getTime() > cutoff).reduce((total, task) => total + task.minutes, 0); }
  get weekPercent(): number { const goal = Number(this.profile.weeklyHours); return goal > 0 ? Math.min(100, Math.round(this.weekMinutes / (goal * 60) * 100)) : 0; }
  get hasWeeklyGoal(): boolean { return Number(this.profile.weeklyHours) > 0; }
  get queuedTasks():typeof this.tasks{if(this.showBacklog)return [...this.tasks.filter(task=>!task.done),...this.tasks.filter(task=>task.done)];const decisions=this.learningPlan?.decisions;if(Array.isArray(decisions))return this.tasks.filter(task=>!task.done&&decisions.some((item:any)=>item.taskId===task.id&&item.action==='keep')).slice(0,5);return [...this.tasks.filter(task=>!task.done),...this.tasks.filter(task=>task.done)].slice(0,5);}
  taskPlanReason(id:string):string{const decision=this.learningPlan?.decisions?.find((item:any)=>item.taskId===id);return decision?`${decision.action}: ${decision.reason}`:'';}
  openMemoryEvidence(observation:any):void{const checkId=observation.source?.checkId;if(checkId){const check=this.diagnosticState?.checks?.find((item:any)=>item.id===checkId);if(check){this.openRecallCheck(check);document.getElementById('recall-check')?.scrollIntoView({block:'center'});return;}}const session=this.sessions.find(item=>item.id===observation.source?.sessionId);if(session){this.go('Interviews');this.selectedHistory=session;}}

  get scheduledMinutes():number{return (this.learningPlan?.schedule||[]).reduce((sum:number,block:any)=>sum+Number(block.count||1)*Number(block.minutesEach||0),0);}
  get teachingActionLabel():string{return String(typeof this.learningPlan?.teachingAction==='string'?this.learningPlan.teachingAction:this.learningPlan?.teachingAction?.action||this.learningPlan?.teachingAction?.kind||'').replace(/_/g,' ');}
  get speechDestinationLabel():string {
    if (this.localSpeechDestination === 'hosted') return 'Audio destination: authenticated hosted companion. Temporary files are removed after transcription.';
    if (this.localSpeechDestination === 'companion') return 'Audio destination: this computer’s companion. Temporary files are removed after transcription.';
    if (this.localSpeechDestination === 'browser-service') return 'Audio destination: browser speech service; this may be remote. No local-only guarantee.';
    return '';
  }
  get speechDictationNote():string {
    if (this.localSpeechReady && this.localSpeechDestination === 'hosted') return 'Hosted companion dictation with Whisper. Audio is sent to the authenticated companion and temporary files are removed after transcription. One-minute clips maximum.';
    if (this.localSpeechReady) return 'Private companion dictation with Whisper. Audio stays on this computer’s companion and temporary files are removed after transcription. One-minute clips maximum.';
    if (this.localSpeechDestination === 'browser-service') return 'Browser dictation may send audio to its speech service. For local-only dictation, fix local Whisper in Connections.';
    return this.speechSupported ? 'Browser dictation is unavailable until local speech readiness is checked. Type your answer or configure local Whisper dictation in Connections.' : 'Type your answer or configure local Whisper dictation in Connections.';
  }
  coachPrompt(message:string):void{this.coachInput=message;document.getElementById('coach-message')?.focus();}

  get completedTasks(): number { return this.tasks.filter(t => t.done).length; }
  get elapsedLabel(): string { return `${Math.floor(this.sessionElapsed / 60).toString().padStart(2, '0')}:${(this.sessionElapsed % 60).toString().padStart(2, '0')}`; }
  get candidateAnswers(): number { return this.transcript.filter(t => t.role === 'candidate').length; }
  get currentQuestion(): string { return [...this.transcript].reverse().find(t => t.role === 'interviewer')?.content || ''; }
  async request(path: string, options: RequestInit = {}): Promise<any> {
    const requestToken=this.accessToken;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), (path.includes('/turn') || path === '/api/interviews' || path === '/api/coach' || (path.includes('/api/retrieval/') && path.endsWith('/answer'))) ? 130000 : path.includes('/native-labs/run') ? 30000 : path.includes('/speech/transcribe') ? 110000 : 20000);
    try {
      const response = await fetch(this.api + path, { ...options, signal: options.signal || controller.signal, headers: { 'Content-Type': 'application/json', ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}), ...options.headers } });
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
      this.backendMessage = 'Interview service connected. Sign in to open your private workspace.';
      if (this.accessToken) await this.loadRemote();
      else if (this.authConfig.supabase) {
        const client = createClient(this.authConfig.supabase.url, this.authConfig.supabase.anonKey, {auth:{storage:sessionStorage,persistSession:true}});
        const {data} = await client.auth.getSession();
        if (data.session) { const auth = await this.request('/api/auth/github', { method:'POST', body:JSON.stringify({accessToken:data.session.access_token}) }); this.setAuth(auth.accessToken, 'GitHub account'); await this.loadRemote(); history.replaceState(null, '', location.pathname); }
      }
    } catch (error) { if(this.backend==='online'){if(!tokenAtCheck&&this.accessToken){this.clearAuthState();this.backendMessage='Local service connected, but sign-in could not load private data. Try unlocking again.';}else if(this.isAuthRejection(error)){this.clearAuthState();this.backendMessage='Your session expired. Sign in again to open your workspace.';}else{this.backendMessage='The interview service is available, but your private workspace could not be refreshed. Try again.';}}else{this.backend='offline';this.backendMessage='The interview service is unavailable. Try again when it is online.';} }
  }
  private isAuthRejection(error: unknown): boolean { const status=(error as {status?:number})?.status; return status===401||status===403||/Service returned (401|403)\b/.test(this.errorText(error)); }
  private clearAuthState(): void { this.accessToken='';this.authLabel='';this.workspaceReady=false;sessionStorage.removeItem('im-access-token');sessionStorage.removeItem('im-auth-label');this.resetPrivateState(); }
  setAuth(token: string, label: string): void { this.accessToken = token; this.authLabel = label; sessionStorage.setItem('im-access-token', token); sessionStorage.setItem('im-auth-label', label); }
  async signInLocal(): Promise<void> { const tokenBefore=this.accessToken; this.authBusy = true; this.authError = ''; let signedInHere=false; try { const auth = await this.request('/api/auth/local', {method:'POST',body:'{}'}); this.setAuth(auth.accessToken, 'Local owner'); signedInHere=true; await this.loadRemote(); this.notify('Local workspace unlocked on this computer.'); } catch(error) { if(signedInHere && this.accessToken!==tokenBefore)this.clearAuthState(); this.authError = this.errorText(error); } finally { this.authBusy = false; } }
  async signInGithub(): Promise<void> { if (!this.authConfig?.supabase) return; this.authBusy = true; try { const client = createClient(this.authConfig.supabase.url, this.authConfig.supabase.anonKey, {auth:{storage:sessionStorage,persistSession:true}}); const {error} = await client.auth.signInWithOAuth({provider:'github', options:{redirectTo:location.origin}}); if(error) throw error; } catch(error) { this.authError=this.errorText(error); this.authBusy=false; } }
  async signOut(): Promise<void> {const logout=this.request('/api/auth/logout',{method:'POST',body:'{}'}).catch(()=>{});this.clearAuthState();if(this.authConfig?.supabase){const client=createClient(this.authConfig.supabase.url,this.authConfig.supabase.anonKey,{auth:{storage:sessionStorage,persistSession:true}});void client.auth.signOut({scope:'local'});}this.view='Today';this.backendMessage='Workspace locked. Sign in to load your private data.';this.notify('Workspace locked. Your private data remains in its encrypted vault.');await logout;}
  async resetWorkspace(): Promise<void> {
    if (!this.accessToken || this.authBusy) return;
    const scope = this.authConfig?.deployment === 'remote' ? 'your hosted account' : 'this local workspace';
    if (!window.confirm(`Permanently delete all personal data from ${scope}? This removes your profile, interviews, saved work, learning progress, and tutor history. This cannot be undone.`)) return;
    this.authBusy = true;
    this.authError = '';
    try {
      await this.request('/api/data', { method: 'DELETE', body: '{}' });
      await this.request('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined);
      this.clearAuthState();
      if (this.authConfig?.supabase) {
        const client = createClient(this.authConfig.supabase.url, this.authConfig.supabase.anonKey, { auth: { storage: sessionStorage, persistSession: true } });
        void client.auth.signOut({ scope: 'local' });
      }
      this.view = 'Today';
      this.notify('Your data was deleted. Sign in to start with a blank workspace.');
    } catch (error) {
      this.authError = this.errorText(error);
    } finally {
      this.authBusy = false;
    }
  }
  async loadRemote(): Promise<void> {
    const [profile, providers, interviews, tasks, curriculum] = await Promise.all([this.request('/api/profile'),this.request('/api/providers'),this.request('/api/interviews'),this.request('/api/tasks'),this.request('/api/curriculum')]);
    this.backendProfile = profile; this.profile = {...this.profile, name:profile.name,role:profile.role,experience:profile.experience || '',location:profile.location || '',targetMarket:profile.markets.join(' & '),targetDate:profile.targetDate,weeklyHours:profile.weeklyHours || '',focus:profile.goal,cvName:profile.resumeName||this.profile.cvName};
    this.providers=providers; this.configured=providers.some((provider:any)=>provider.ready); this.curriculum=curriculum;
    this.protectedTaskAnswers=Object.fromEntries(tasks.filter((task:any)=>task.answer).map((task:any)=>[task.id,task.answer]));
    this.tasks=tasks.map((task:any)=>({id:task.id,title:task.title,category:task.skill,minutes:task.durationMinutes,detail:task.instruction,done:task.completed}));
    this.activeInterviews=interviews.filter((item:any)=>item.status==='active');
    this.sessions=interviews.filter((item:any)=>item.status==='completed').map((item:any)=>this.mapInterview(item)).sort((a:Session,b:Session)=>b.date.localeCompare(a.date));

    const extras=await Promise.allSettled([this.request('/api/learning-plan'),this.request('/api/native-labs'),this.request('/api/speech'),this.request('/api/practice'),this.request('/api/role-packs'),this.request('/api/diagnostics')]);if(extras[0].status==='fulfilled'){this.learningPlan=extras[0].value;this.coachMessages=this.learningPlan.coachMessages||[];this.profileSuggestions=Object.keys(this.learningPlan.profileSuggestions||{}).length?this.learningPlan.profileSuggestions:undefined;}if(extras[1].status==='fulfilled')this.nativeLab=extras[1].value;if(extras[2].status==='fulfilled'){this.localSpeechReady=extras[2].value.ready;this.localSpeechMessage=extras[2].value.message;this.localSpeechDestination=extras[2].value.destination||'companion';}if(extras[3]?.status==='fulfilled')this.practice=extras[3].value;if(extras[4]?.status==='fulfilled')this.rolePacks=Array.isArray(extras[4].value)?extras[4].value:extras[4].value.selected||[];if(extras[5]?.status==='fulfilled')this.restoreDiagnostic(extras[5].value);
    this.backendMessage=this.configured ? 'Workspace unlocked. A CLI harness is ready for interviews.' : 'Workspace unlocked. Connect a CLI harness to enable AI follow-ups.';
    if (!this.workspaceReady && !profile.confirmed) this.view = 'Profile';
    this.workspaceReady = true;
  }
  mapTranscript(interview:any): Turn[] { return interview.turns.flatMap((turn:any)=>[{role:'interviewer' as const,content:turn.question},...(turn.answer?[{role:'candidate' as const,content:turn.answer}]:[])]); }
  mapInterview(interview:any): Session { return {id:interview.id,title:({'project':'Project deep dive','technical':'Technical interview','coding':'Live coding & debugging','writing':'Technical writing','design':'Full-stack system design','behavioral':'Leading an engineering team','hr':'Recruiter & HR screen'} as Record<string,string>)[interview.round] || interview.round,date:interview.createdAt,minutes:Math.max(1,Math.ceil((interview.elapsedSeconds??0)/60)),answers:interview.turns.filter((turn:any)=>turn.answer).length,strict:interview.mode==='exam',transcript:this.mapTranscript(interview),assessment:interview.assessment,turns:interview.turns,source:'server',round:interview.round}; }
  roundType(): string { return ({'angular-architecture':'technical','system-design':'design','leadership':'behavioral','javascript':'coding','project':'project','writing':'writing','hr':'hr'} as Record<string,string>)[this.selectedRound.id]||'technical'; }
  typeForRound(round:Round):string{return ({'angular-architecture':'technical','system-design':'design','leadership':'behavioral','javascript':'coding','project':'project','writing':'writing','hr':'hr'} as Record<string,string>)[round.id]||'technical';}
  roundForType(type:string):Round{return this.allRounds.find(round=>this.typeForRound(round)===type)||this.rounds[0];}
  get interviewLoop():{round:Round;active:any;latest?:Session}[]{return ['project','technical','coding','writing','design','behavioral','hr'].map(type=>({round:this.roundForType(type),active:this.activeInterviews.find(interview=>interview.round===type),latest:this.sessions.find(session=>session.source==='server'&&session.round===type)}));}
  updateActive(interview:any):void{if(!interview?.id)return;this.activeInterviews=interview.status==='completed'?this.activeInterviews.filter(item=>item.id!==interview.id):[interview,...this.activeInterviews.filter(item=>item.id!==interview.id)];}
  startSessionTimer():void{if(this.timer)clearInterval(this.timer);this.timer=setInterval(()=>{this.sessionElapsed++;if(this.sessionElapsed%10===0&&!this.sessionBusy)void this.saveSessionProgress();},1000);}
  resumeInterview(raw:any):void{this.modalReturnFocus=document.activeElement as HTMLElement;this.selectedRound=this.roundForType(raw.round);this.harness=raw.provider;this.strictMode=raw.mode==='exam';this.interviewSettings=raw.settings||this.interviewSettings;this.sessionId=raw.id;this.sessionSource='server';this.transcript=this.mapTranscript(raw);this.answer=raw.draft||'';this.sessionElapsed=raw.elapsedSeconds||0;this.questionIndex=Math.max(0,raw.turns.length-1);this.sessionAssessment=raw.assessment;const last=raw.turns.at(-1);this.retryAnswer=last?.answer&&last.assessment?.status!=='assessed'?last.answer:'';this.sessionComplete=false;this.sessionBusy=false;this.sessionError=this.retryAnswer?'Your last answer is saved. Retry its assessment or finish this round.':'';this.progressStatus='Resumed from your encrypted vault.';this.cameraError='';this.sessionStage='live';this.startSessionTimer();setTimeout(()=>document.querySelector<HTMLElement>('.interview-modal .close-button')?.focus());}
  onAnswerChanged():void{if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);if(this.sessionSource==='server')this.progressSaveTimer=setTimeout(()=>void this.saveSessionProgress(),900);}
  async saveSessionProgress():Promise<boolean>{if(!this.accessToken||this.sessionSource!=='server'||this.sessionStage!=='live'||this.sessionBusy||this.sessionComplete||this.progressSaving)return false;const id=this.sessionId,token=this.accessToken;this.progressSaving=true;this.progressStatus='Saving draft and time…';try{const result=await this.request(`/api/interviews/${id}/save-progress`,{method:'POST',body:JSON.stringify({elapsedSeconds:this.sessionElapsed,draft:this.answer})});if(token!==this.accessToken||id!==this.sessionId||this.sessionBusy)return false;this.updateActive(result.interview);this.progressStatus='Draft and time saved to the encrypted vault.';return true;}catch(error){if(token===this.accessToken)this.progressStatus='Draft save unavailable. Keep this page open and try Save & pause again.';return false;}finally{if(token===this.accessToken)this.progressSaving=false;}}
  async pauseSession():Promise<void>{if(this.sessionBusy||this.pausing)return;this.pausing=true;await this.settlePendingAudio(true);const saved=await this.saveSessionProgress();this.pausing=false;if(saved){this.closeSession();this.notify('Round paused. Continue it from Interviews on another day.');}}
  openSession(round: Round = this.rounds[0]): void { this.stopCoachDictation(true);this.modalReturnFocus=document.activeElement as HTMLElement;setTimeout(()=>document.querySelector<HTMLElement>('.interview-modal .close-button')?.focus());this.selectedRound = round;this.interviewSettings={stage:this.typeForRound(round)==='behavioral'?'behavioral':this.typeForRound(round)==='hr'?'screen':['coding','writing','design'].includes(this.typeForRound(round))?'work_sample':'technical',persona:'neutral',pressure:'standard'};this.sessionStage = 'prepare'; this.sessionError = ''; this.cameraError = ''; }
  async startSession(): Promise<void> {
    if(this.sessionBusy)return;
    if(!this.accessToken || !this.backendProfile?.confirmed || !this.selectedProviderReady) {this.sessionError='Sign in, save your profile, and select a ready AI provider to begin an adaptive interview.';return;}
    const tokenAtStart=this.accessToken, startGeneration=++this.sessionStartGeneration;
    this.sessionComplete=false;this.sessionBusy=true;this.sessionError='';this.finishDraftWarning=false;this.transcript=[];this.answer='';this.retryAnswer='';this.sessionAssessment=undefined;this.questionIndex=0;this.sessionElapsed=0;
    try {
      const interview=await this.request('/api/interviews',{method:'POST',body:JSON.stringify({provider:this.harness,round:this.roundType(),mode:this.strictMode?'exam':'learn',durationMinutes:this.selectedRound.duration,settings:this.interviewSettings})});if(tokenAtStart!==this.accessToken||startGeneration!==this.sessionStartGeneration)return;this.sessionId=interview.id;this.sessionSource='server';this.transcript=this.mapTranscript(interview);this.updateActive(interview);
      this.sessionStage='live';this.progressStatus=this.sessionSource==='server'?'Drafts and time save to your encrypted vault.':'';this.speakQuestion();this.startSessionTimer();
    } catch(error){if(tokenAtStart===this.accessToken&&startGeneration===this.sessionStartGeneration)this.sessionError=`AI interview could not start: ${this.errorText(error)} Check your provider in Connections, then retry.`;}
    finally{if(tokenAtStart===this.accessToken&&startGeneration===this.sessionStartGeneration)this.sessionBusy=false;}
  }
  async sendAnswer(retry=false): Promise<void> {
    const tokenAtStart=this.accessToken;
    const content=(retry?this.retryAnswer:this.answer).trim();if(!content||this.sessionBusy||this.sessionComplete)return;
    this.finishDraftWarning=false;if(!retry){this.transcript.push({role:'candidate',content});this.answer='';}this.sessionBusy=true;this.sessionError='';
    if(this.sessionSource==='server') {
      try { const result=await this.request(`/api/interviews/${encodeURIComponent(this.sessionId)}/turn`,{method:'POST',body:JSON.stringify({answer:content,elapsedSeconds:this.sessionElapsed})});this.updateActive(result.interview);this.transcript=this.mapTranscript(result.interview);this.questionIndex=Math.max(0,result.interview.turns.length-1);this.sessionAssessment=result.interview.assessment;this.retryAnswer=result.recoverableError?content:'';this.sessionError=result.recoverableError||'';if(result.interview.status==='completed'){this.sessionComplete=true;this.sessionError='The interview is complete. Opening your report…';} }
      catch(error){if(tokenAtStart!==this.accessToken)return;this.retryAnswer=content;this.sessionError=`Follow-up unavailable: ${this.errorText(error)} Your answer is retained. Retry the same answer or finish.`;}
    }
    this.sessionBusy=false;this.speakQuestion();if(this.sessionComplete&&this.sessionSource==='server')await this.finishSession();
  }
  makeSession(): Session { return { id: this.sessionId, title: this.selectedRound.title, date: new Date().toISOString(), minutes: Math.max(1, Math.ceil(this.sessionElapsed / 60)), answers: this.candidateAnswers, strict: this.strictMode, transcript: [...this.transcript], source: this.sessionSource, assessment: this.sessionAssessment, round:this.roundType() }; }
  async finishSession(discardDraft = false): Promise<void> {
    const tokenAtStart=this.accessToken;
    if(this.finishing||this.sessionBusy)return;if(this.answer.trim()&&!discardDraft){this.finishDraftWarning=true;this.sessionError='Your draft has not been submitted for assessment. Send it first, or choose Finish without submitting draft. The draft will not appear as an assessed answer.';return;}this.finishDraftWarning=false;this.finishing=true;if(this.timer)clearInterval(this.timer);await this.settlePendingAudio(true);this.stopMedia();
    let session=this.makeSession();
    if(this.sessionSource==='server')try{const saved=await this.request(`/api/interviews/${this.sessionId}/complete`,{method:'POST',body:JSON.stringify({elapsedSeconds:this.sessionElapsed})});session={...this.mapInterview(saved),minutes:session.minutes};this.updateActive(saved);}catch{if(tokenAtStart!==this.accessToken)return;try{const current=await this.request(`/api/interviews/${this.sessionId}`);if(current.status!=='completed')throw new Error('Interview is still active.');session={...this.mapInterview(current),minutes:session.minutes};this.updateActive(current);}catch{this.finishing=false;this.sessionError='The service could not finish this round. Your answers are retained. Try finishing again when the service is available.';this.startSessionTimer();return;}}
    if(tokenAtStart!==this.accessToken)return;
    this.answer='';
    this.sessions=[session,...this.sessions.filter(item=>item.id!==session.id)];this.lastSession=session;this.sessionStage='debrief';this.finishing=false;
    if(session.source==='server')void this.loadRemote().catch(()=>this.notify('Interview saved. Recheck the connection to refresh your learning plan.'));
  }
  closeSession(): void { this.sessionStartGeneration++;this.sessionBusy=false;if(this.progressSaveTimer)clearTimeout(this.progressSaveTimer);this.sessionStage = 'closed';setTimeout(()=>this.modalReturnFocus?.focus()); void this.settlePendingAudio(true); this.stopMedia(); this.stopCoachDictation(true); if (this.timer) clearInterval(this.timer); }
  async toggleCamera(): Promise<void> {
    if (this.cameraOn) { this.cameraGeneration++; this.cameraStream?.getTracks().forEach(track => track.stop()); this.cameraStream = undefined; this.cameraOn = false; return; }
    this.cameraError = '';
    const generation=++this.cameraGeneration, sessionId=this.sessionId;
    try { const stream=await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }); if(generation!==this.cameraGeneration||this.sessionStage!=='live'||sessionId!==this.sessionId){stream.getTracks().forEach(track=>track.stop());return;} this.cameraStream = stream; this.cameraOn = true; setTimeout(() => { if (this.cameraOn && this.cameraStream===stream && this.cameraPreview) { this.cameraPreview.nativeElement.srcObject = stream; void this.cameraPreview.nativeElement.play(); } }); }
    catch { if(generation===this.cameraGeneration&&this.sessionStage==='live'&&sessionId===this.sessionId)this.cameraError = 'Camera access was not granted. You can continue with voice or text.'; }
  }
  async toggleSpeech(): Promise<void> {
    if (this.speechStarting || this.speechTranscribing) return;
    if (this.questionSpeaking) { this.speechError = 'Wait until the interviewer finishes the question before starting the microphone.'; return; }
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
          this.localSpeechDestination = status.destination || 'companion';
          if (!this.localSpeechReady) {
            this.speechError = `${status.message || 'Private local dictation is unavailable.'} Browser speech was not started; type your answer or fix local speech in Connections.`;
            return;
          }
        } catch { if (generation === this.speechGeneration) { this.localSpeechReady = false; this.localSpeechDestination = 'unknown'; this.speechError = 'Private local dictation could not be checked. Browser speech was not started; type your answer or retry after checking Connections.'; } return; }
      } else this.localSpeechReady = false;
      if (generation !== this.speechGeneration) return;
      window.speechSynthesis?.cancel();
      if (this.localSpeechReady) { await this.toggleLocalSpeech(); return; }
      this.localSpeechDestination = 'browser-service';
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
        this.listening = false;
        const pending = (async () => {
          if (!active() || failed || this.discardAudio) return;
          this.speechTranscribing = true;
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            if (!blob.size) { this.speechError = 'No audio was recorded. Check your microphone input and try again.'; return; }
            const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Audio could not be read.')); reader.readAsDataURL(blob); });
            if (!active()) return;
            this.speechTranscribeController = new AbortController();
            const result = await this.request('/api/speech/transcribe', { method: 'POST', body: JSON.stringify({ base64 }), signal: this.speechTranscribeController.signal });
            if (active()) {
              if (result.text?.trim()) { this.answer += (this.answer ? ' ' : '') + result.text; this.onAnswerChanged(); }
              else this.speechError = 'No speech was detected. Check your microphone input and try again.';
            }
          } catch (error) { if (active()) this.speechError = this.errorText(error); }
          finally { this.speechTranscribeController = undefined; if (active()) this.speechTranscribing = false; }
        })();
        let tracked!: Promise<void>;
        tracked = pending.finally(() => { if (this.pendingAudioPromise === tracked) this.pendingAudioPromise = Promise.resolve(); });
        this.pendingAudioPromise = tracked;
      });
      recorder.start(); this.listening = true;
      this.audioTimeout = timeout = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 60000);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (active()) { this.listening = false; this.speechError = this.speechFailure(error instanceof Error ? error.name : 'unknown'); }
    }
  }
  private stopSpeechInputForPlayback():void {
    this.speechGeneration++;
    this.speechStarting=false;
    this.discardAudio = true;
    if (this.audioTimeout) clearTimeout(this.audioTimeout);
    if (this.audioRecorder?.state === 'recording') this.audioRecorder.stop();
    this.audioStream?.getTracks().forEach(track => track.stop()); this.audioStream = undefined;
    this.speechTranscribeController?.abort(); this.speechTranscribeController = undefined;
    const recognition = this.recognition; this.recognition = undefined; recognition?.abort();
    this.listening = false;
  }
  async settlePendingAudio(discard = true):Promise<void> {
    if (discard) this.stopSpeechInputForPlayback();
    await this.pendingAudioPromise.catch(() => undefined);
    this.speechTranscribing = false;
  }
  stopMedia(): void {
    this.stopSpeechInputForPlayback(); this.cameraGeneration++; this.speechTranscribing = false; this.speechError = '';
    this.audioChunks = [];
    window.speechSynthesis?.cancel(); this.questionSpeaking=false; this.cameraStream?.getTracks().forEach(track => track.stop()); this.cameraStream = undefined; this.cameraOn = false; this.listening = false;
  }
  preventPaste(event: ClipboardEvent): void { if (this.strictMode) { event.preventDefault(); this.pasteWarning = 'Paste is disabled in strict mode. Use your own words.'; this.recordIntegrity('paste_blocked','A paste attempt was blocked.'); setTimeout(() => this.pasteWarning = '', 4000); } }
  toggleTask(task: typeof this.tasks[number]): void { task.done = !task.done; if(task.done)this.taskCompletionDates[task.id]=new Date().toISOString();else delete this.taskCompletionDates[task.id];this.saveLocal('im-task-dates',this.taskCompletionDates); if(this.accessToken)void this.request(`/api/tasks/${task.id}`,{method:'PUT',body:JSON.stringify({completed:task.done})}).catch(()=>this.notify('Task change is temporary. The encrypted vault could not be updated.')); }
  async saveProfile(): Promise<void> {
    this.profileError='';
    if(!this.accessToken){this.profileError='Sign in to save and confirm your profile.';return;}
    if(!this.profile.name.trim()||!this.profile.role.trim()||!this.profile.targetDate||!Number.isFinite(Number(this.profile.weeklyHours))||Number(this.profile.weeklyHours)<1||Number(this.profile.weeklyHours)>40){this.profileError='Enter your name, target role, target date, and 1–40 hours per week.';return;}
    this.profileSaving=true;
    try {const payload={...(this.backendProfile||{employer:'',stack:[],gaps:[],projects:[]}),name:this.profile.name.trim(),role:this.profile.role.trim(),experience:String(this.profile.experience),location:this.profile.location,markets:this.profile.targetMarket.split(/[&,]/).map(s=>s.trim()).filter(Boolean),goal:this.profile.focus,targetDate:this.profile.targetDate,weeklyHours:Number(this.profile.weeklyHours),dailyMinutes:this.backendProfile?.dailyMinutes??undefined,studyDays:this.backendProfile?.studyDays?.length?this.backendProfile.studyDays:undefined,confirmed:true};const saved=await this.request('/api/profile',{method:'PUT',body:JSON.stringify(payload)});this.backendProfile=saved?.name!==undefined?saved:payload;const plan=await this.request('/api/learning-plan');this.learningPlan=plan;this.coachMessages=plan.coachMessages||[];this.profileSuggestions=Object.keys(plan.profileSuggestions||{}).length?plan.profileSuggestions:undefined;this.view='Today';this.notify('Profile confirmed and saved to your encrypted vault.');}
    catch(error){this.profileError=this.errorText(error);}
    finally{this.profileSaving=false;}
  }
  coachInput = '';
  coachBusy = false;
  coachError = '';
  coachRetryMessage = '';
  private coachRequestId = '';
  private coachRequestMessage = '';
  private coachRequestProvider = '';
  onCoachInputChanged():void{if(this.coachInput.trim()!==this.coachRequestMessage){this.coachRequestId='';this.coachRequestMessage='';this.coachRequestProvider='';}}
  readonly studyDays = [{value:1,label:'Monday'},{value:2,label:'Tuesday'},{value:3,label:'Wednesday'},{value:4,label:'Thursday'},{value:5,label:'Friday'},{value:6,label:'Saturday'},{value:0,label:'Sunday'}];
  formatScheduleDate(date:string):string{return new Date(date.length===10?date+'T00:00:00Z':date).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});}

  coachMessages: {id:string;role:'user'|'assistant';content:string;at:string}[] = [];
  profileSuggestions: Record<string, any> | undefined;
  profileError = '';
  finishDraftWarning = false;
  profileList(field:string):string{return (this.backendProfile?.[field]||[]).join('\n');}
  setProfileList(field:string,value:string):void{this.backendProfile={...(this.backendProfile||{}),[field]:value.split(/\n|,/).map(item=>item.trim()).filter(Boolean),confirmed:false};}
  get suggestionEntries():{label:string;value:string}[]{return Object.entries(this.profileSuggestions||{}).map(([label,value])=>({label,value:Array.isArray(value)?value.join(', '):String(value)}));}
  startProfileChat():void{this.go('Learning');if(!this.coachInput)this.coachInput='Help me prepare a short discovery session. Reuse my confirmed profile and ask only the most useful missing question about my role and level, actual projects, interview stages/date, weekly time, language or accommodations. Separate my experience from goals and uncertainty. Propose any profile changes for my review; do not invent facts or assign a full syllabus before diagnosis.';setTimeout(()=>document.getElementById('coach-message')?.focus());}
  applyProfileSuggestions():void{const suggestions=this.profileSuggestions;if(!suggestions)return;for(const key of ['role','experience','location'] as const)if(suggestions[key]!==undefined)this.profile[key]=suggestions[key];if(suggestions['goal']!==undefined)this.profile.focus=suggestions['goal'];if(suggestions['markets'])this.profile.targetMarket=suggestions['markets'].join(' & ');this.backendProfile={...(this.backendProfile||{}),...suggestions,confirmed:false};this.profileSuggestions=undefined;this.go('Profile');this.notify('Suggestions applied to your draft. Review every field and Save profile to confirm.');}
  async sendCoach(retry=false):Promise<void>{
    const message=(retry?this.coachRetryMessage:this.coachInput).trim();if(!message||this.coachBusy||this.coachDictating||this.coachSpeechStarting||this.coachTranscribing)return;
    if(!this.accessToken||!this.selectedProviderReady){this.coachError='Sign in and select a ready AI provider in Connections to talk to your tutor.';return;}
    if(!this.coachRequestId||this.coachRequestMessage!==message||this.coachRequestProvider!==this.harness){this.coachRequestId=crypto.randomUUID();this.coachRequestMessage=message;this.coachRequestProvider=this.harness;}const requestId=this.coachRequestId;
    this.coachBusy=true;this.coachError='';const token=this.accessToken;
    try{const result=await this.request('/api/coach',{method:'POST',body:JSON.stringify({provider:this.harness,message,requestId})});if(token!==this.accessToken)return;this.coachInput='';this.coachRetryMessage='';this.coachRequestId='';this.coachRequestMessage='';this.coachRequestProvider='';this.coachMessages=result.messages||[...this.coachMessages,{id:crypto.randomUUID(),role:'user',content:message,at:new Date().toISOString()},{id:crypto.randomUUID(),role:'assistant',content:result.reply,at:new Date().toISOString()}];this.profileSuggestions=result.profileSuggestions&&Object.keys(result.profileSuggestions).length?result.profileSuggestions:this.profileSuggestions;const refreshed=await Promise.allSettled([this.request('/api/tasks'),this.request('/api/learning-plan')]);if(token!==this.accessToken)return;if(refreshed[0].status==='fulfilled'){const tasks=refreshed[0].value;this.protectedTaskAnswers=Object.fromEntries(tasks.filter((task:any)=>task.answer).map((task:any)=>[task.id,task.answer]));this.tasks=tasks.map((task:any)=>({id:task.id,title:task.title,category:task.skill,minutes:task.durationMinutes,detail:task.instruction,done:task.completed}));}if(refreshed[1].status==='fulfilled')this.learningPlan=refreshed[1].value;if(refreshed.some(item=>item.status==='rejected'))this.notify('Tutor reply saved. Refresh the connection to reload all learning tasks.');}
    catch(error){if(token===this.accessToken){this.coachError=this.errorText(error);this.coachRetryMessage=message;}}
    finally{if(token===this.accessToken)this.coachBusy=false;}
  }
  readCoachReply():void{
    if(this.coachDictating||this.coachTranscribing||this.coachSpeechStarting)return;
    if(this.coachSpeaking){window.speechSynthesis?.cancel();this.coachSpeaking=false;return;}
    const text=[...this.coachMessages].reverse().find(message=>message.role==='assistant')?.content;if(!text)return;
    if(!('speechSynthesis'in window)){this.notify('Read-aloud is unavailable in this browser. The full tutor reply remains onscreen.');return;}
    const voice=window.speechSynthesis.getVoices().find(item=>item.localService&&item.lang.startsWith('en'));
    if(!voice){this.notify('No local English voice is available. The full reply remains onscreen.');return;}
    window.speechSynthesis.cancel();const speech=new SpeechSynthesisUtterance(text);speech.voice=voice;speech.lang=voice.lang;this.coachSpeaking=true;speech.onend=()=>this.speechZone.run(()=>this.coachSpeaking=false);speech.onerror=()=>this.speechZone.run(()=>this.coachSpeaking=false);window.speechSynthesis.speak(speech);
  }
  async toggleCoachDictation():Promise<void>{
    if(this.coachDictating){this.stopCoachDictation();return;}
    if(this.coachBusy||this.coachSpeechStarting||this.coachTranscribing||!this.accessToken)return;
    this.coachSpeechError='';window.speechSynthesis?.cancel();this.coachSpeaking=false;
    if(!this.localSpeechReady){this.coachSpeechError='Speech is not ready. Check Connections or type your message. No browser speech service was started.';return;}
    if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){this.coachSpeechError='Microphone recording is unavailable in this browser. You can type instead.';return;}
    this.coachSpeechStarting=true;const generation=++this.coachSpeechGeneration,token=this.accessToken;
    const active=()=>generation===this.coachSpeechGeneration&&token===this.accessToken;
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      if(!active()){stream.getTracks().forEach(track=>track.stop());return;}
      this.coachStream=stream;const recorder=new MediaRecorder(stream),chunks:Blob[]=[];this.coachRecorder=recorder;
      recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      recorder.onerror=()=>{if(active()){this.coachSpeechError='Recording failed. Type your message or try the microphone again.';this.stopCoachDictation(true);}};
      recorder.onstop=()=>this.speechZone.run(()=>{stream.getTracks().forEach(track=>track.stop());if(this.coachSpeechTimeout)clearTimeout(this.coachSpeechTimeout);if(!active())return;this.coachDictating=false;this.coachTranscribing=true;
        void(async()=>{try{const blob=new Blob(chunks,{type:recorder.mimeType||'audio/webm'});if(!blob.size)throw new Error('No audio was captured. Please try again.');const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Audio could not be read.'));reader.readAsDataURL(blob);});if(!active())return;const result=await this.request('/api/speech/transcribe',{method:'POST',body:JSON.stringify({base64})});if(active()){if(result.text?.trim())this.coachInput+=(this.coachInput?' ':'')+result.text.trim();else this.coachSpeechError='No speech was detected. Type or record your message again.';}}catch(error){if(active())this.coachSpeechError=this.errorText(error);}finally{if(active())this.coachTranscribing=false;}})();
      });
      recorder.start();this.coachDictating=true;this.coachSpeechTimeout=setTimeout(()=>this.stopCoachDictation(),60000);
    }catch(error){if(active())this.coachSpeechError=this.speechFailure(error instanceof Error?error.name:'unknown');}finally{if(active())this.coachSpeechStarting=false;}
  }
  stopCoachDictation(discard=false):void{if(discard){this.coachSpeechGeneration++;this.coachSpeechStarting=false;this.coachDictating=false;this.coachTranscribing=false;this.coachSpeechError='';}if(this.coachSpeechTimeout)clearTimeout(this.coachSpeechTimeout);if(this.coachRecorder?.state==='recording')this.coachRecorder.stop();this.coachStream?.getTracks().forEach(track=>track.stop());this.coachStream=undefined;}
  async saveArtifactRevision():Promise<void>{
    if(!this.exercise||this.practiceBusy)return;
    if(!await this.saveExercise())return;
    const taskId=this.exercise.id,revisions:{kind:'code'|'diagram'|'text';content:any}[]=[];
    if(this.exerciseAnswer.trim())revisions.push({kind:'text',content:{text:this.exerciseAnswer}});
    if(this.labCode.trim())revisions.push({kind:'code',content:{code:this.labCode}});
    if(this.nativeCode.trim()&&this.nativeCode!==this.labCode)revisions.push({kind:'code',content:{code:this.nativeCode}});
    if(this.exercise.round==='design'||this.diagramNodes.length)revisions.push({kind:'diagram',content:{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote}});
    if(!revisions.length){this.artifactStatus='Add an answer, code or diagram before saving an evidence revision.';return;}
    this.practiceBusy=true;this.practiceError='';this.artifactStatus='';
    try{for(const revision of revisions)await this.request('/api/practice/artifacts',{method:'POST',body:JSON.stringify({idempotencyKey:crypto.randomUUID(),taskId,...revision})});this.artifactStatus='Evidence revisions saved. Inspect their hashes and attached checks below; results apply only to the code that was run.';this.practice=await this.request('/api/practice');}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}
  }
  prepareStorySource():void{this.storyDraft.sourceQuote=[this.storyDraft.situation,this.storyDraft.action,this.storyDraft.ownership,this.storyDraft.tradeoffs,this.storyDraft.outcome].filter(Boolean).join('\n');this.storyDraft.confirmed=false;}
  async saveStory():Promise<void>{if(this.practiceBusy||!this.accessToken)return;this.practiceBusy=true;this.practiceError='';try{await this.request('/api/practice/stories',{method:'PUT',body:JSON.stringify({...this.storyDraft,sourceQuote:this.storyDraft.sourceQuote,competencies:this.storyCompetencies.split(',').map(item=>item.trim()).filter(Boolean)})});this.practice=await this.request('/api/practice');this.notify('Story saved. Missing outcomes remain questions, not invented achievements.');}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}}
  async setOutcomeConsent(enabled:boolean):Promise<void>{this.practiceBusy=true;this.practiceError='';try{await this.request('/api/practice/consent',{method:'PUT',body:JSON.stringify({enabled})});this.practice=await this.request('/api/practice');}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}}
  restoreDiagnostic(state:any):void{
    this.diagnosticState=state;
    if(!this.diagnosticSession)this.diagnosticSession=[...(state.sessions||[])].reverse().find((item:any)=>item.status==='active');
    if(this.activeCheck)return;
    const allowed=new Set(this.rolePacks.flatMap((pack:any)=>pack.competencies.map((item:any)=>item.id)));
    const standalone=[...(state.checks||[])].filter((check:any)=>check.purpose==='retrieval'&&(!state.goalFingerprint||check.goalFingerprint===state.goalFingerprint)&&['awaiting_answer','pending','not_assessed'].includes(check.status)&&(!allowed.size||allowed.has(check.competencyId))).sort((a:any,b:any)=>b.createdAt.localeCompare(a.createdAt))[0];
    const diagnosticCheck=this.diagnosticSession?state.checks?.find((check:any)=>check.id===this.diagnosticSession.checkIds?.at(-1)):undefined;
    const check=standalone&&(!diagnosticCheck||standalone.createdAt>diagnosticCheck.createdAt)?standalone:diagnosticCheck;
    if(check){if(check.purpose==='retrieval')this.diagnosticSession=undefined;this.openRecallCheck(check);}
  }
  openRecallCheck(check:any):void{this.activeCheck=check;this.checkAnswer=check.answer||'';this.checkAssistance=check.assistance||'unknown';this.checkTranscription=check.transcriptionQuality||'clear';this.checkHelp=undefined;this.checkScaffolding='';this.checkCorrection=false;this.checkError='';}
  async startDiagnostic():Promise<void>{if(this.checkBusy)return;this.checkBusy=true;this.checkError='';try{const session=await this.request('/api/diagnostics',{method:'POST',body:JSON.stringify({requestId:crypto.randomUUID()})});this.diagnosticSession=session;this.openRecallCheck(session.checks.at(-1));this.diagnosticState=await this.request('/api/diagnostics');}catch(error){this.checkError=this.errorText(error);}finally{this.checkBusy=false;}}
  async startRetrieval(competencyId:string):Promise<void>{
    if(this.checkBusy)return;
    const pending=[...(this.diagnosticState?.checks||[])].filter((check:any)=>check.purpose==='retrieval'&&check.competencyId===competencyId&&(!this.diagnosticState?.goalFingerprint||check.goalFingerprint===this.diagnosticState.goalFingerprint)&&['awaiting_answer','pending','not_assessed'].includes(check.status)).sort((a:any,b:any)=>b.createdAt.localeCompare(a.createdAt))[0];
    if(pending){this.openRecallCheck(pending);this.diagnosticSession=undefined;document.getElementById('recall-check')?.scrollIntoView({block:'center'});return;}
    this.checkBusy=true;this.checkError='';try{const check=await this.request('/api/retrieval',{method:'POST',body:JSON.stringify({requestId:crypto.randomUUID(),competencyId})});this.openRecallCheck(check);this.diagnosticSession=undefined;this.diagnosticState=await this.request('/api/diagnostics');document.getElementById('recall-check')?.scrollIntoView({block:'center'});}catch(error){this.checkError=this.errorText(error);}finally{this.checkBusy=false;}
  }
  async submitRecall():Promise<void>{if(!this.activeCheck||!this.checkAnswer.trim()||this.checkBusy)return;const id=this.activeCheck.id;this.checkBusy=true;this.checkError='';try{if(this.checkCorrection)await this.request(`/api/retrieval/${id}/correction`,{method:'PUT',body:JSON.stringify({answer:this.checkAnswer})});const result=await this.request(`/api/retrieval/${id}/answer`,{method:'POST',body:JSON.stringify({provider:this.harness,answer:this.checkAnswer,assistance:this.checkAssistance,transcriptionQuality:this.checkCorrection?'corrected':this.checkTranscription})});this.activeCheck=result;this.checkCorrection=false;this.checkError=result.recoverableError||'';this.diagnosticState=await this.request('/api/diagnostics');}catch(error){this.checkError=this.errorText(error);}finally{this.checkBusy=false;}}
  async nextDiagnostic():Promise<void>{if(!this.diagnosticSession||this.checkBusy)return;this.checkBusy=true;this.checkError='';try{const session=await this.request(`/api/diagnostics/${this.diagnosticSession.id}/next`,{method:'POST',body:'{}'});this.diagnosticSession=session;if(session.status==='active')this.openRecallCheck(session.checks.at(-1));this.diagnosticState=await this.request('/api/diagnostics');}catch(error){this.checkError=this.errorText(error);}finally{this.checkBusy=false;}}
  async revealRecall():Promise<void>{if(!this.activeCheck?.answer||this.checkBusy)return;this.checkBusy=true;this.checkError='';try{const result=await this.request(`/api/retrieval/${this.activeCheck.id}/reveal`,{method:'POST',body:'{}'});this.activeCheck=result.check;this.checkHelp=result.lesson;this.checkScaffolding=result.scaffolding;}catch(error){this.checkError=this.errorText(error);}finally{this.checkBusy=false;}}
  attemptLesson(competency:any):void{this.coachPrompt(`I want an active attempt for ${competency.title} (${competency.id}). Ask this question without revealing a solution first: ${competency.lesson.activeAttempt}. Let me answer, distinguish hints from independent work, and use my response before planning another task.`);document.getElementById('coach-message')?.scrollIntoView({block:'center'});}
  async recordOutcome():Promise<void>{if(this.practiceBusy||!this.practice?.consent?.enabled)return;this.practiceBusy=true;this.practiceError='';try{await this.request('/api/practice/outcomes',{method:'POST',body:JSON.stringify({idempotencyKey:crypto.randomUUID(),...this.outcomeDraft,...(!this.outcomeDraft.itemId?{itemId:undefined}:{})})});this.practice=await this.request('/api/practice');this.notify('Candidate-reported practice event saved. This is not a validated assessment.');}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}}
  async deleteOutcomes():Promise<void>{if(this.practiceBusy)return;this.practiceBusy=true;this.practiceError='';try{await this.request('/api/practice/outcomes',{method:'DELETE'});this.practice=await this.request('/api/practice');this.notify('Learning-outcome events and consent deleted.');}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}}
  async requestDelivery(session:Session):Promise<void>{if(this.practiceBusy)return;this.practiceBusy=true;this.practiceError='';try{this.deliveryReview=await this.request('/api/practice/delivery',{method:'POST',body:JSON.stringify({interviewId:session.id})});}catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}}
  async correctTranscript(session:Session,turn:any):Promise<void>{
    const text=this.transcriptCorrection[turn.id]?.trim();if(!text||this.practiceBusy)return;this.practiceBusy=true;this.practiceError='';
    try{await this.request('/api/practice/corrections',{method:'PUT',body:JSON.stringify({interviewId:session.id,turnId:turn.id,text})});this.practice=await this.request('/api/practice');const updated=this.mapInterview(await this.request(`/api/interviews/${session.id}`));this.sessions=this.sessions.map(item=>item.id===updated.id?updated:item);if(this.selectedHistory?.id===updated.id)this.selectedHistory=updated;if(this.lastSession?.id===updated.id)this.lastSession=updated;this.deliveryReview=undefined;this.notify('Correction saved separately. The earlier assessment no longer supports the corrected wording.');}
    catch(error){this.practiceError=this.errorText(error);}finally{this.practiceBusy=false;}
  }
  hasTranscriptCorrection(turnId:string):boolean{return Boolean(this.practice?.corrections?.some((item:any)=>item.turnId===turnId));}
  rehearseStory(story:any):void{this.coachPrompt(`Help me retrieve and rehearse my confirmed story under a different behavioral question. Ask one question and probe my own actions, ownership and real outcome without inventing anything. Story: ${JSON.stringify(story).slice(0,7000)}`);document.getElementById('coach-message')?.scrollIntoView({block:'center'});}
  async uploadCv(event: Event): Promise<void> {
    const input=event.target as HTMLInputElement;const file=input.files?.[0];this.cvError='';if(!file)return;
    if(!/\.(pdf|txt)$/i.test(file.name)){this.cvError='Choose a PDF or text file.';input.value='';return;}if(file.size>5*1024*1024){this.cvError='Choose a file smaller than 5 MB.';input.value='';return;}
    this.profile.cvName=file.name;this.profile.cvSize=file.size;
    if(!this.accessToken){this.notify('Filename is temporary. Unlock the service to extract and save CV text to the encrypted vault.');return;}
    this.resumeBusy=true;try{const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('File could not be read.'));reader.readAsDataURL(file);});const result=await this.request('/api/resume',{method:'POST',body:JSON.stringify({name:file.name,base64})});this.backendProfile={...this.backendProfile,resumeName:result.name,resumeText:result.text,confirmed:false};this.notify('CV text extracted. Review it and confirm your profile.');}catch(error){this.cvError=this.errorText(error);}finally{this.resumeBusy=false;}
  }
  async cancelAssessment():Promise<void>{if(this.sessionSource!=='server'||this.cancelBusy)return;this.cancelBusy=true;try{const result=await this.request(`/api/interviews/${this.sessionId}/cancel`,{method:'POST',body:'{}'});if(result.interview){this.transcript=this.mapTranscript(result.interview);this.retryAnswer=[...this.transcript].reverse().find(turn=>turn.role==='candidate')?.content||'';}this.sessionError=result.cancelled?'Assessment cancelled. Your answer is saved; retry or finish.':'No active assessment to cancel.';}catch(error){this.sessionError=this.errorText(error);}finally{this.cancelBusy=false;}}
  async runNativeLab():Promise<void>{
    if(!this.exercise||this.nativeBusy)return;
    const exerciseId=this.exercise.id,code=this.nativeCode;this.nativeCodeAtRun=code;this.nativeBusy=true;this.nativeError='';this.nativeResults=[];this.saveLocal(`im-native-${exerciseId}`,code);
    try{const result=await this.request('/api/native-labs/run',{method:'POST',body:JSON.stringify({exerciseId,code})});if(this.exercise?.id!==exerciseId)return;if(this.nativeCode===code){this.nativeResults=result.results||[];this.nativeError=result.error||'';if(result.artifactId)this.practice=await this.request('/api/practice');}else this.nativeError='Code changed during execution. Run again for this revision.';}
    catch(error){if(this.exercise?.id===exerciseId)this.nativeError=this.errorText(error);}finally{this.nativeBusy=false;}
  }
  async checkProvider(id:string):Promise<void>{this.checkingProvider=id;try{const status=await this.request(`/api/providers/${id}/check`,{method:'POST',body:'{}'});this.providers=this.providers.map(provider=>provider.id===id?status:provider);this.configured=this.providers.some(provider=>provider.ready);this.notify(status.message);}catch(error){this.notify(this.errorText(error));}finally{this.checkingProvider='';}}
  speakQuestion():void{if(!this.questionVoice||!('speechSynthesis' in window))return;this.stopSpeechInputForPlayback();window.speechSynthesis.cancel();const voice=window.speechSynthesis.getVoices().find(voice=>voice.localService&&voice.lang.startsWith('en'));if(!voice){this.questionVoice=false;this.notify('No local English voice is available on this device. You can read the question onscreen.');return;}const speech=new SpeechSynthesisUtterance(this.currentQuestion);speech.voice=voice;speech.lang='en-GB';speech.rate=.95;this.questionSpeaking=true;const clear=()=>{this.questionSpeaking=false;};speech.onend=clear;speech.onerror=clear;window.speechSynthesis.speak(speech);}
  toggleQuestionVoice():void{this.questionVoice=!this.questionVoice;if(this.questionVoice)this.speakQuestion();else {window.speechSynthesis?.cancel();this.questionSpeaking=false;}}
  recordIntegrity(type:string,detail:string):void { if(this.sessionSource==='server')void this.request(`/api/interviews/${this.sessionId}/integrity`,{method:'POST',body:JSON.stringify({type,detail})}).catch(()=>{}); }
  openExercise(exercise:any):void {this.sandboxFrame?.remove();this.sandboxFrame=undefined;if(this.labTimeout)clearTimeout(this.labTimeout);this.labBusy=false;exercise={...exercise,...this.curriculum.find(item=>item.id===exercise.id)};this.exercise=exercise;let saved:any;try{const parsed=JSON.parse(this.protectedTaskAnswers[exercise.id]||'null');if(parsed?.format==='interview-master-work-v1')saved=parsed;}catch{}this.nativeCode=saved?.nativeCode??this.readLocal(`im-native-${exercise.id}`,this.nativeLab?.exercises?.[exercise.id]?.starterCode||'');this.nativeError='';this.nativeResults=[];this.exerciseAnswer=saved?.answer??this.readLocal(`im-answer-${exercise.id}`,this.protectedTaskAnswers[exercise.id]||'');this.labCode=saved?.code??this.readLocal(`im-code-${exercise.id}`,exercise.starterCode||'');this.labResults=[];this.labError='';this.artifactStatus='';const diagram=saved?.diagram??this.readLocal<any>(`im-diagram-${exercise.id}`,{nodes:[],edges:[],note:''});this.diagramNodes=diagram.nodes;this.diagramEdges=diagram.edges;this.diagramNote=diagram.note;this.selectedNode=0;}
  openTask(task:typeof this.tasks[number]):void {this.openExercise({id:task.id,title:task.title,skill:task.category,prompt:task.detail,deliverable:'Show your work, explain the trade-offs, and describe how you verified it.',rubric:['Address the assigned exercise directly.','Use a concrete example and evidence from your work.','Explain what you would test or improve next.']});}
  async saveExercise():Promise<boolean> {if(!this.exercise)return false;const id=this.exercise.id;this.saveLocal(`im-answer-${id}`,this.exerciseAnswer);this.saveLocal(`im-code-${id}`,this.labCode);this.saveLocal(`im-native-${id}`,this.nativeCode);this.saveDiagram();if(!this.accessToken){this.notify('Work retained temporarily on this page; it is not saved to the encrypted vault.');return false;}const answer=JSON.stringify({format:'interview-master-work-v1',answer:this.exerciseAnswer,code:this.labCode,nativeCode:this.nativeCode,diagram:{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote}});if(answer.length>18000){this.notify('Work exceeds the 18,000-character save limit. Shorten it before saving to the encrypted vault.');return false;}try{await this.request(`/api/tasks/${id}`,{method:'PUT',body:JSON.stringify({answer})});this.protectedTaskAnswers[id]=answer;this.notify('Your work is saved to the encrypted vault.');return true;}catch(error){this.notify('Work is temporary. The encrypted vault could not be updated.');return false;}}
  async reviewExerciseWithTutor():Promise<void>{if(!this.exercise||this.coachBusy)return;const title=this.exercise.title;if(!await this.saveExercise())return;const work=JSON.stringify({answer:this.exerciseAnswer,code:this.labCode,nativeCode:this.nativeCode,diagram:{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote},checks:{browser:this.labCode===this.labCodeAtRun?this.labResults:[],native:this.nativeCode===this.nativeCodeAtRun?this.nativeResults:[],browserError:this.labError,nativeError:this.nativeError}}).slice(0,12000);this.coachInput=`Review my saved work for ${title}. Explain what is correct and what I should improve, teach any prerequisite I missed, and adapt my next learning tasks. My work: ${work}`;this.go('Learning');await this.sendCoach();}

  addNode():void {if(this.diagramNodes.length>=12){this.notify('Keep this sketch focused: up to 12 components. Describe further detail in the notes.');return;}const label=this.nodeLabel.trim();if(!label)return;const index=this.diagramNodes.length;this.diagramNodes.push({id:Date.now()+this.diagramNodes.length,label,x:25+(index%3)*190,y:25+Math.floor(index/3)*105});this.nodeLabel='';this.saveDiagram();}
  chooseNode(id:number):void {if(this.selectedNode&&this.selectedNode!==id){if(!this.diagramEdges.some(e=>e.from===this.selectedNode&&e.to===id))this.diagramEdges.push({from:this.selectedNode,to:id});this.selectedNode=0;this.saveDiagram();}else this.selectedNode=this.selectedNode===id?0:id;}
  removeNode():void {if(!this.selectedNode)return;this.diagramNodes=this.diagramNodes.filter(node=>node.id!==this.selectedNode);this.diagramEdges=this.diagramEdges.filter(edge=>edge.from!==this.selectedNode&&edge.to!==this.selectedNode);this.selectedNode=0;this.saveDiagram();}
  nodePosition(id:number,axis:'x'|'y'):number{return this.diagramNodes.find(node=>node.id===id)?.[axis]||0;}
  saveDiagram():void {if(this.exercise)this.saveLocal(`im-diagram-${this.exercise.id}`,{nodes:this.diagramNodes,edges:this.diagramEdges,note:this.diagramNote});}
  async runLab():Promise<void>{
    if(!this.exercise?.hasTests||this.labBusy)return;
    const exerciseId=this.exercise.id,code=this.labCode;this.labBusy=true;this.labError='';this.labResults=[];this.labCodeAtRun=code;this.labEvidence=undefined;this.saveLocal(`im-code-${exerciseId}`,code);
    try{const prepared=await this.request('/api/labs/prepare',{method:'POST',body:JSON.stringify({exerciseId,code})});if(this.exercise?.id!==exerciseId||this.labCode!==code){this.labBusy=false;return;}
      this.labEvidence=prepared.artifactId&&prepared.testVersion?{artifactId:prepared.artifactId,testVersion:prepared.testVersion}:undefined;this.sandboxFrame?.remove();const frame=document.createElement('iframe');frame.sandbox.add('allow-scripts');frame.hidden=true;frame.src='/sandbox.html';this.sandboxFrame=frame;this.labRunId=crypto.randomUUID();const runId=this.labRunId;
      frame.onload=()=>{if(this.sandboxFrame===frame)frame.contentWindow?.postMessage({channel:'interview-master-lab',id:runId,code:prepared.code,tests:prepared.tests},'*');};document.body.appendChild(frame);this.labTimeout=setTimeout(()=>{if(this.sandboxFrame!==frame)return;this.labBusy=false;this.labError='Execution exceeded the time limit. Check for infinite loops.';frame.remove();this.sandboxFrame=undefined;},(prepared.timeoutMs||3000)+1500);
    }catch(error){if(this.exercise?.id===exerciseId)this.labError=this.errorText(error);this.labBusy=false;}
  }
  receiveLabResult(event:MessageEvent):void{
    if(!this.sandboxFrame||event.source!==this.sandboxFrame.contentWindow||event.data?.channel!=='interview-master-lab'||event.data.id!==this.labRunId)return;
    if(this.labTimeout)clearTimeout(this.labTimeout);this.labBusy=false;this.sandboxFrame.remove();this.sandboxFrame=undefined;
    if(this.labCode!==this.labCodeAtRun){this.labResults=[];this.labError='Code changed during execution. Run again for this revision.';return;}
    this.labResults=event.data.results||[];this.labError=event.data.error||'';
    if(this.labEvidence){const evidence=this.labEvidence;void this.request(`/api/practice/artifacts/${evidence.artifactId}/checks`,{method:'POST',body:JSON.stringify({testVersion:evidence.testVersion,results:this.labResults.map(result=>({name:result.message,passed:result.passed})),...(this.labError?{error:this.labError}:{})})}).then((artifact:any)=>{if(this.practice)this.practice={...this.practice,artifacts:[...(this.practice.artifacts||[]).filter((item:any)=>item.id!==artifact.id),artifact]};}).catch(()=>this.notify('Checks finished, but their evidence could not be saved. Run again to retry.'));}
  }
  async exportBackup():Promise<void>{if(this.backupPassphrase.length<12){this.backupError='Use a passphrase of at least 12 characters.';return;}this.backupBusy=true;this.backupError='';try{const backup=await this.request('/api/export',{method:'POST',body:JSON.stringify({passphrase:this.backupPassphrase})});const url=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='interview-master-backup.encrypted.json';a.click();URL.revokeObjectURL(url);this.backupPassphrase='';this.notify('Encrypted backup downloaded. Keep the passphrase separately.');}catch(error){this.backupError=this.errorText(error);}finally{this.backupBusy=false;}}
  async importBackup(event:Event):Promise<void>{const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;if(this.backupPassphrase.length<12){this.backupError='Enter your backup passphrase first.';return;}this.backupBusy=true;this.backupError='';try{const backup=JSON.parse(await file.text());await this.request('/api/import',{method:'POST',body:JSON.stringify({passphrase:this.backupPassphrase,backup})});await this.loadRemote();this.backupPassphrase='';this.notify('Backup restored to your local workspace.');}catch(error){this.backupError=this.errorText(error);}finally{this.backupBusy=false;}}
  formatDate(date: string): string { return new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }
  errorText(error: unknown): string { return error instanceof Error ? error.message : 'The service could not be reached.'; }
}
