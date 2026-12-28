import { z } from 'zod';
import { CONTRACT_VERSION, ErrorEnvelope, type RouteSpec } from './index.ts';

const json = (s: z.ZodType, io: 'input' | 'output' = 'output') => {
  const { $schema: _, ...schema } = z.toJSONSchema(s, { io }) as Record<string, unknown>;
  return { 'application/json': { schema } };
};

export function buildOpenApi(routes: readonly RouteSpec[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    const parameters: unknown[] = [...r.path.matchAll(/:(\w+)/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }));
    for (const [name, schema] of Object.entries(r.query?.shape ?? {})) parameters.push({ name, in: 'query', required: false, schema: json(schema as z.ZodType, 'input')['application/json'].schema });
    if (r.idempotent) parameters.push({ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 100 } });
    (paths[path] ??= {})[r.method.toLowerCase()] = {
      summary: r.summary, parameters, security: r.public ? [] : [{ session: [] }],
      ...(r.body ? { requestBody: { required: true, content: json(r.body, 'input') } } : {}),
      responses: { [r.status]: { description: 'Success', content: json(r.response) }, default: { description: 'Error', content: json(ErrorEnvelope) } },
    };
  }
  return {
    openapi: '3.1.0', info: { title: 'Enterprise AI Platform API', version: CONTRACT_VERSION }, paths,
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'platform_session' } } },
  };
}
