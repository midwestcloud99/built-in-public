import { writeFileSync } from 'node:fs';
import { allRoutes } from '../modules/registry.ts';
import { buildOpenApi } from '../packages/contracts/openapi.ts';
writeFileSync(new URL('../packages/contracts/openapi.json', import.meta.url), JSON.stringify(buildOpenApi(allRoutes()), null, 2) + '\n');
