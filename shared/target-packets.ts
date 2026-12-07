import { z } from 'zod';
import type { Profile } from './types.js';
const text=(max:number)=>z.string().trim().max(max);
export const questionSourceSchema=z.object({kind:z.enum(['adaptive','candidate']),packetId:text(100).min(1).optional(),packetVersion:z.number().int().positive().optional(),questionId:text(100).min(1).optional()}).strict();
export const targetPacketInputSchema=z.object({
 name:text(160).min(1),reviewed:z.literal(true),
 overrides:z.object({role:text(300).min(1).optional(),company:text(200).optional(),targetDate:z.iso.date().optional(),jobDescription:text(12000).optional(),resumeText:text(60000).optional(),resumeName:text(200).optional()}).strict(),
 stages:z.array(z.enum(['screen','technical','behavioral','work_sample'])).min(1).max(4).refine(items=>new Set(items).size===items.length),
 artifactId:text(100).min(1).optional(),
 questions:z.array(z.object({id:text(100).min(1),text:text(2000).min(1),enabled:z.boolean()}).strict()).max(20).refine(items=>new Set(items.map(item=>item.id)).size===items.length),
 source:z.object({kind:z.enum(['profile','manual','saved-session']),label:text(200).min(1),sessionId:text(100).min(1).optional()}).strict().refine(source=>(source.kind==='saved-session')===Boolean(source.sessionId),{message:'Only saved-session sources require an interview ID.'}),
}).strict();
const rawText=(max:number)=>z.string().max(max);
export const packetProfileSchema=z.object({name:rawText(160),role:rawText(300),experience:rawText(1000),employer:rawText(300),location:rawText(300).optional(),stack:z.array(rawText(120)).max(40),markets:z.array(rawText(120)).max(20),goal:rawText(3000),targetDate:rawText(30),weeklyHours:z.number().min(0).max(80),gaps:z.array(rawText(500)).max(30),projects:z.array(rawText(1000)).max(30),language:rawText(120).optional(),accommodations:rawText(1000).optional(),interviewStages:z.array(rawText(200)).max(10).optional(),dailyMinutes:z.number().int().min(5).max(240).optional(),studyDays:z.array(z.number().int().min(0).max(6)).max(7).optional(),confirmed:z.literal(true),company:rawText(200).optional(),companyType:z.enum(['mnc','startup','product','bank']).optional(),jobDescription:rawText(12000).optional(),resumeText:rawText(60000).optional(),resumeName:rawText(200).optional()}) satisfies z.ZodType<Profile>;
export const targetPacketSchema=targetPacketInputSchema.extend({baseProfile:packetProfileSchema,id:z.uuid(),version:z.number().int().positive(),contentHash:z.string().regex(/^[a-f0-9]{64}$/),createdAt:z.iso.datetime(),updatedAt:z.iso.datetime()});
export const targetPacketStateSchema=z.array(targetPacketSchema).max(50).refine(items=>new Set(items.map(item=>item.id)).size===items.length);
export const targetPacketSnapshotSchema=z.object({packet:targetPacketSchema,questionMode:z.enum(['adaptive','mixed','candidate']),profileHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type TargetPacket=z.infer<typeof targetPacketSchema>;
export type TargetPacketSnapshot=z.infer<typeof targetPacketSnapshotSchema>;
export type QuestionSource=z.infer<typeof questionSourceSchema>;
