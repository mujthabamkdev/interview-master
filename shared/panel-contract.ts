import { z } from 'zod';

const id = z.string().trim().min(1).max(100);
export const panelStageSchema = z.enum(['screen', 'behavioral', 'technical', 'work_sample']);
export const panelStagesSchema = z.array(panelStageSchema).min(2).max(4).refine(items => new Set(items).size === items.length, 'Choose distinct stages.');
export const panelCompletionSchema = z.object({ sessionId: id, fatigue: z.number().int().min(0).max(10), timeManagement: z.string().trim().min(1).max(2000), linkedAt: z.string().datetime() }).strict();
export const panelContextSchema = z.object({ role:z.string().max(300),goal:z.string().max(3000),company:z.string().max(200).nullable() }).strict();
export const panelRecordSchema = z.object({ id, title: z.string().trim().min(1).max(160), stages: panelStagesSchema, completedStages: z.array(panelCompletionSchema).max(4), createdAt: z.string().datetime(), activeSessionId:id.optional(),context:panelContextSchema.optional() }).strict().refine(value => value.completedStages.length <= value.stages.length && new Set(value.completedStages.map(item => item.sessionId)).size === value.completedStages.length && (!value.activeSessionId || (value.completedStages.length < value.stages.length && !value.completedStages.some(item=>item.sessionId===value.activeSessionId) && !!value.context)), 'Invalid stage progression.');
export const panelStateSchema = z.object({ loops: z.array(panelRecordSchema).max(200) }).strict().refine(state => new Set(state.loops.map(loop => loop.id)).size === state.loops.length, 'Duplicate panel IDs.');
export type PanelStage = z.infer<typeof panelStageSchema>;
export type PanelRecord = z.infer<typeof panelRecordSchema>;
export interface PanelEvidence { sessionId: string; turnId: string; quote: string; observation: string; dimensionId?: string; level?: number }
export interface PanelHandoff { stage: PanelStage; sessionId: string; evidence: PanelEvidence[]; fatigue: number; timeManagement: string; nextStage?: PanelStage }
export interface PanelLoop extends PanelRecord {
  status: 'active' | 'completed';
  handoffs: PanelHandoff[];
  debrief?: { evidence: PanelEvidence[]; patterns: { dimensionId: string; sessionIds: string[]; levels: number[] }[]; issues: string[]; reflections: { stage: PanelStage; fatigue: number; timeManagement: string }[]; limitations: string };
}
