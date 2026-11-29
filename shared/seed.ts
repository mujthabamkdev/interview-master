import type { Profile, RoundType, LearningTask } from './types.js';
export const defaultProfile: Profile = {
 name: 'Mujthaba', role: 'Senior / Lead Frontend Engineer', experience: '8+ years', employer: 'BASF, Kuala Lumpur', location: 'Kuala Lumpur, Malaysia',
 stack: ['Angular', 'TypeScript', 'JavaScript', 'Node.js', 'Java / Spring', 'SQL'], markets: ['Kuala Lumpur', 'Germany (English-speaking)'],
 goal: 'Senior Angular-first roles with full-stack capability; explain decisions and own implementations confidently.',
 targetDate: '2027-04-01', weeklyHours: 5, gaps: ['Backend internals', 'Trade-off explanations', 'Practical DSA'],
 projects: ['BASF Angular frontend development', 'Payments and installment card binding', 'Insurance payment recovery', 'Java to Angular / Spring modernization'], confirmed: false
};
export const rounds: Record<RoundType,{title:string;minutes:number;question:string;skills:string[]}> = {
 project: {title:'Project deep dive',minutes:30,question:'Choose a recent Angular feature you personally owned. What problem did it solve, what did you implement, and which architectural decision was hardest to make?',skills:['Ownership','Architecture','Communication']},
 technical:{title:'Technical conversation',minutes:30,question:'An Angular page sends duplicate API requests and sometimes shows stale results when filters change quickly. How would you diagnose it and design a reliable solution?',skills:['Angular','RxJS','Debugging']},
 coding:{title:'Live coding & debugging',minutes:45,question:'Implement debounce(fn, delay) in TypeScript. Preserve the latest arguments and caller context, add a cancel method, and explain how you would test rapid calls and cancellation.',skills:['TypeScript','Testing','Async execution']},
 writing:{title:'Technical writing',minutes:25,question:'Write a short design note for migrating a legacy report-rendering flow to HTML templates. Include constraints, alternatives, rollout, and how you would detect regressions.',skills:['Clarity','Trade-offs','Migration']},
 design:{title:'Frontend & system design',minutes:45,question:'Design a multi-tenant internal document portal with search, uploads, and role-based access. Clarify requirements, sketch the frontend/API/data boundaries, and discuss security and failure handling.',skills:['System design','Security','Frontend architecture']},
 behavioral:{title:'Behavioral & leadership',minutes:30,question:'Tell me about a production issue or technical disagreement where you had to align several teams. What did you personally do, what alternatives did you consider, and what changed?',skills:['Leadership','Collaboration','Evidence']},
 hr:{title:'Recruiter & HR screen',minutes:20,question:'Walk me through your experience and why this senior frontend role is your next step. What kind of team and responsibilities are you looking for?',skills:['Positioning','Motivation','Communication']}
};
export function initialTasks(): LearningTask[] { const dueAt=new Date().toISOString();return [
 {id:'angular-race',title:'Fix a request race',skill:'Angular / RxJS',instruction:'Build a filter-driven list. Reproduce a stale response, then fix it with switchMap and write a test proving the older response never wins. Explain the cancellation behavior aloud.',sourceUrl:'https://angular.dev/guide/http/making-requests',durationMinutes:45,completed:false,dueAt},
 {id:'backend-ownership',title:'Trace a request end to end',skill:'Backend internals',instruction:'Choose an API you know. Explain HTTP validation, authentication, database transactions, errors, and retries. Write the failure path as well as the happy path; mark anything you need to verify.',sourceUrl:'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick',durationMinutes:30,completed:false,dueAt},
 {id:'project-story',title:'Make ownership concrete',skill:'Communication',instruction:'Prepare a two-minute project story: problem, your exact contribution, alternatives, verification, outcome. Use only defensible facts, then answer three follow-up questions without notes.',durationMinutes:15,completed:false,dueAt}
 ];}
