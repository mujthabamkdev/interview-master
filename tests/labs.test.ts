import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerLabRoutes } from '../server/labs.js';
import { curriculum } from '../shared/curriculum.js';
test('curriculum has 40 unique original exercises and six runnable labs',()=>{assert.equal(curriculum.length,40);assert.equal(new Set(curriculum.map(e=>e.id)).size,40);assert.equal(curriculum.filter(e=>e.tests).length,6);});
test('lab preparation transpiles but never executes supplied source',async()=>{const app=Fastify();await registerLabRoutes(app);const response=await app.inject({method:'POST',url:'/api/labs/prepare',payload:{exerciseId:'debounce',code:'throw new Error("candidate code must not run on the server"); const n: number = 1;'}});assert.equal(response.statusCode,200);assert.doesNotMatch(response.json().code,/: number/);await app.close();});
test('does not pretend written exercises have executable checks',async()=>{const app=Fastify();await registerLabRoutes(app);const response=await app.inject({method:'POST',url:'/api/labs/prepare',payload:{exerciseId:'race',code:'x'}});assert.equal(response.statusCode,400);await app.close();});
