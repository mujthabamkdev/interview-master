import type { Profile, RoundType, LearningTask } from './types.js';
export const defaultProfile: Profile = {
 name: '', role: '', experience: '', employer: '', location: '',
 stack: [], markets: [], goal: '', targetDate: '', weeklyHours: 0,
 gaps: [], projects: [], confirmed: false
};
export const rounds: Record<RoundType,{title:string;minutes:number;question:string;skills:string[]}> = {
 project: {title:'Project deep dive',minutes:30,question:'Choose a recent Angular feature you personally owned. What problem did it solve, what did you implement, and which architectural decision was hardest to make?',skills:['Ownership','Architecture','Communication']},
 technical:{title:'Technical conversation',minutes:30,question:'An application sends duplicate API requests and sometimes shows stale results when filters change quickly. How would you diagnose it and design a reliable solution?',skills:['Technical reasoning','Debugging']},
 coding:{title:'Live coding & debugging',minutes:45,question:'Implement debounce(fn, delay) in TypeScript. Preserve the latest arguments and caller context, add a cancel method, and explain how you would test rapid calls and cancellation.',skills:['TypeScript','Testing','Async execution']},
 writing:{title:'Technical writing',minutes:25,question:'Write a short design note for migrating a legacy report-rendering flow to HTML templates. Include constraints, alternatives, rollout, and how you would detect regressions.',skills:['Clarity','Trade-offs','Migration']},
 design:{title:'Frontend & system design',minutes:45,question:'Design a multi-tenant internal document portal with search, uploads, and role-based access. Clarify requirements, sketch the frontend/API/data boundaries, and discuss security and failure handling.',skills:['System design','Security','Frontend architecture']},
 behavioral:{title:'Behavioral & leadership',minutes:30,question:'Tell me about a production issue or technical disagreement where you had to align several teams. What did you personally do, what alternatives did you consider, and what changed?',skills:['Leadership','Collaboration','Evidence']},
 hr:{title:'Recruiter & HR screen',minutes:20,question:'Walk me through your experience and why this senior frontend role is your next step. What kind of team and responsibilities are you looking for?',skills:['Positioning','Motivation','Communication']}
};
// New workspaces acquire tasks only from a tutor conversation, interview evidence, or an explicit library exercise.
export function initialTasks(): LearningTask[] { return []; }
