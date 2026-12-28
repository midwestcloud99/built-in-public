// Each finished module adds one import and one entry here.
import { ROUTES } from '../packages/contracts/index.ts';
import type { PlatformModule } from '../packages/module-kit/index.ts';
import { agents } from './agents/index.ts';
import { aiInfrastructure } from './ai-infrastructure/index.ts';
import { data } from './data/index.ts';
import { engineering } from './engineering/index.ts';
import { executive } from './executive/index.ts';
import { governance } from './governance/index.ts';
import { knowledge } from './knowledge/index.ts';

export const MODULES: readonly PlatformModule[] = [agents, aiInfrastructure, data, engineering, executive, governance, knowledge];
export const allRoutes = (modules = MODULES) => [...ROUTES, ...modules.flatMap(m => (m.routes ?? []).map(r => r.spec))];
