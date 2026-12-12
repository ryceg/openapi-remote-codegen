import { describe, it, expect } from 'vitest';
import {
  planFileInvalidations,
  refreshThunks,
  resolveInvalidationTarget,
} from '../utils/invalidation.js';
import { generateRemoteFunctions, parameterShape } from '../generators/remote-functions.js';
import { resolveConfig } from '../config.js';
import type { OperationInfo, ParsedSpec } from '../types.js';
import { clientInDeclarationOrder } from './fixtures/client.js';

const config = resolveConfig({});
const shapeOf = (operation: OperationInfo) => parameterShape(operation, config);

function op(overrides: Partial<OperationInfo> = {}): OperationInfo {
  return {
    operationId: 'Foods_GetFavorites',
    tag: 'V4 Foods',
    method: 'get',
    path: '/api/v4/foods/favorites',
    remoteType: 'query',
    invalidates: [],
    parameters: [],
    isVoidResponse: false,
    ...overrides,
  };
}

describe('resolveInvalidationTarget', () => {
  it('resolves a bare name within the declaring operation\'s tag', () => {
    const target = op();
    const command = op({ operationId: 'Foods_AddFavorite', remoteType: 'command' });

    expect(resolveInvalidationTarget('GetFavorites', command, [target, command])).toBe(target);
  });

  it('does not resolve a bare name declared under another tag', () => {
    const target = op({ operationId: 'Notes_GetFavorites', tag: 'V4 Notes' });
    const command = op({ operationId: 'Foods_AddFavorite', remoteType: 'command' });

    expect(resolveInvalidationTarget('GetFavorites', command, [target, command])).toBeUndefined();
  });

  it('resolves a qualified operationId under another tag', () => {
    const target = op({ operationId: 'MemberInvite_GetMembers', tag: 'V4 Member Invites' });
    const command = op({ operationId: 'Tenant_RemoveMember', tag: 'V4 Tenant', remoteType: 'command' });

    expect(resolveInvalidationTarget('MemberInvite_GetMembers', command, [target, command])).toBe(
      target
    );
  });

  it('reads the target tag off the spec rather than the operationId prefix', () => {
    // The prefix is the controller name; the tag is what names the file.
    const target = op({ operationId: 'MemberInvite_GetMembers', tag: 'V4 Member Invites' });
    const command = op({ operationId: 'Tenant_RemoveMember', tag: 'V4 Tenant', remoteType: 'command' });

    const plan = planFileInvalidations(
      'V4 Tenant',
      [{ ...command, invalidates: ['MemberInvite_GetMembers'] }],
      [target, command]
    );

    expect(plan.importLines).toEqual([
      "import { getMembers } from './memberInvites.generated.remote.js';",
    ]);
  });

  it('ignores a name that resolves to a command rather than a query', () => {
    const other = op({ operationId: 'Foods_AddFavorite', remoteType: 'command' });
    const command = op({ operationId: 'Foods_RemoveFavorite', remoteType: 'command' });

    expect(resolveInvalidationTarget('AddFavorite', command, [other, command])).toBeUndefined();
  });

  it('ignores a name no operation declares', () => {
    const command = op({ operationId: 'Foods_AddFavorite', remoteType: 'command' });

    expect(resolveInvalidationTarget('GetNothing', command, [command])).toBeUndefined();
  });
});

describe('planFileInvalidations', () => {
  it('emits no import for a query the file declares itself', () => {
    const target = op();
    const command = op({
      operationId: 'Foods_AddFavorite',
      remoteType: 'command',
      invalidates: ['GetFavorites'],
    });

    const plan = planFileInvalidations('V4 Foods', [target, command], [target, command]);

    expect(plan.importLines).toEqual([]);
    expect(plan.usesRequested).toBe(true);
  });

  it('reports no use of requested when nothing resolves', () => {
    const command = op({
      operationId: 'Foods_AddFavorite',
      remoteType: 'command',
      invalidates: ['GetNothing'],
    });

    const plan = planFileInvalidations('V4 Foods', [command], [command]);

    expect(plan.usesRequested).toBe(false);
    expect(plan.importLines).toEqual([]);
  });

  it('aliases an imported name that collides with one the file declares', () => {
    const local = op({ operationId: 'Foods_GetMembers' });
    const remote = op({ operationId: 'MemberInvite_GetMembers', tag: 'V4 Member Invites' });
    const command = op({
      operationId: 'Foods_AddFavorite',
      remoteType: 'command',
      invalidates: ['MemberInvite_GetMembers'],
    });

    const plan = planFileInvalidations('V4 Foods', [local, command], [local, remote, command]);

    expect(plan.importLines).toEqual([
      "import { getMembers as memberInvites_getMembers } from './memberInvites.generated.remote.js';",
    ]);
    expect(plan.targetsByOperationId.get('Foods_AddFavorite')?.[0].localName).toBe(
      'memberInvites_getMembers'
    );
  });

  it('imports a query named by two mutations once', () => {
    const remote = op({ operationId: 'MemberInvite_GetMembers', tag: 'V4 Member Invites' });
    const first = op({
      operationId: 'Foods_AddFavorite',
      remoteType: 'command',
      invalidates: ['MemberInvite_GetMembers'],
    });
    const second = op({
      operationId: 'Foods_RemoveFavorite',
      remoteType: 'command',
      invalidates: ['MemberInvite_GetMembers'],
    });

    const plan = planFileInvalidations('V4 Foods', [first, second], [remote, first, second]);

    expect(plan.importLines).toHaveLength(1);
  });
});

describe('refreshThunks', () => {
  const command = op({
    operationId: 'BodyWeight_Update',
    remoteType: 'command',
    parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }],
  });

  function thunksFor(target: OperationInfo): string[] {
    return refreshThunks(command, [{ operation: target, localName: 'target' }], shapeOf);
  }

  it('pairs a fixed-key refresh with a refreshAll for the argument keys', () => {
    expect(thunksFor(op({ operationId: 'X_GetAll' }))).toEqual([
      '() => target(undefined).refresh()',
      '() => requested(target, Infinity).refreshAll()',
    ]);
  });

  it('passes a lone path parameter bare', () => {
    const target = op({
      operationId: 'X_GetById',
      parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }],
    });

    expect(thunksFor(target)[0]).toBe('() => target(id).refresh()');
  });

  it('passes several path parameters as the object the query takes', () => {
    const target = op({
      operationId: 'X_GetOne',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'kind', in: 'path', required: true, type: 'string' },
      ],
    });
    const multi = op({
      operationId: 'X_Update',
      remoteType: 'command',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'kind', in: 'path', required: true, type: 'string' },
      ],
    });

    expect(refreshThunks(multi, [{ operation: target, localName: 'target' }], shapeOf)[0]).toBe(
      '() => target({ id, kind }).refresh()'
    );
  });

  it('reads the path parameter off params when the mutation also takes query parameters', () => {
    const target = op({
      operationId: 'X_GetById',
      parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }],
    });
    const withQuery = op({
      operationId: 'X_Delete',
      remoteType: 'command',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'force', in: 'query', required: false, type: 'boolean' },
      ],
    });

    expect(refreshThunks(withQuery, [{ operation: target, localName: 'target' }], shapeOf)[0]).toBe(
      '() => target(params.id).refresh()'
    );
  });

  it('builds the query object from params when the mutation also takes query parameters', () => {
    const target = op({
      operationId: 'X_GetOne',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'kind', in: 'path', required: true, type: 'string' },
      ],
    });
    const withQuery = op({
      operationId: 'X_Delete',
      remoteType: 'command',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'kind', in: 'path', required: true, type: 'string' },
        { name: 'force', in: 'query', required: false, type: 'boolean' },
      ],
    });

    expect(refreshThunks(withQuery, [{ operation: target, localName: 'target' }], shapeOf)[0]).toBe(
      '() => target({ id: params.id, kind: params.kind }).refresh()'
    );
  });

  it('skips the fixed key when the mutation cannot supply every path parameter', () => {
    const target = op({
      operationId: 'X_GetOne',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'kind', in: 'path', required: true, type: 'string' },
      ],
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('skips the fixed key when the query is keyed by path and query parameters together', () => {
    const target = op({
      operationId: 'X_GetById',
      parameters: [
        { name: 'id', in: 'path', required: true, type: 'string' },
        { name: 'count', in: 'query', required: false, type: 'integer' },
      ],
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('names no fixed key for a query with a required query parameter', () => {
    // Its argument object is required, so `target(undefined)` would not typecheck.
    const target = op({
      operationId: 'X_GetRange',
      parameters: [
        { name: 'startDate', in: 'query', required: true, type: 'string' },
        { name: 'count', in: 'query', required: false, type: 'integer' },
      ],
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('names no fixed key for a query whose only input is a required body', () => {
    const target = op({
      operationId: 'X_Calculate',
      method: 'post',
      requestBodySchema: 'CalculateRequestSchema',
      requestBodyRequired: true,
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('names no fixed key for a query whose only input is a required inline body', () => {
    const target = op({
      operationId: 'X_Calculate',
      method: 'post',
      inlineRequestBody: { zodSchema: 'z.object({ ids: z.array(z.string()) })', tsType: '{ ids: string[] }' },
      requestBodyRequired: true,
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('names the no-argument key for a query whose only input is an optional body', () => {
    const target = op({
      operationId: 'X_Calculate',
      method: 'post',
      requestBodySchema: 'CalculateRequestSchema',
      requestBodyRequired: false,
    });

    expect(thunksFor(target)).toEqual([
      '() => target(undefined).refresh()',
      '() => requested(target, Infinity).refreshAll()',
    ]);
  });

  it('names no fixed key for a query taking a path parameter and a body', () => {
    // Its argument is `{ id, request }`, not the bare id the mutation holds.
    const target = op({
      operationId: 'X_CalculateFor',
      method: 'post',
      parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }],
      requestBodySchema: 'CalculateRequestSchema',
      requestBodyRequired: false,
    });

    expect(thunksFor(target)).toEqual(['() => requested(target, Infinity).refreshAll()']);
  });

  it('still names the no-argument key for a query taking only query parameters', () => {
    const target = op({
      operationId: 'X_GetAll',
      parameters: [{ name: 'count', in: 'query', required: false, type: 'integer' }],
    });

    expect(thunksFor(target)).toEqual([
      '() => target(undefined).refresh()',
      '() => requested(target, Infinity).refreshAll()',
    ]);
  });
});

describe('a fixed key and the query it names', () => {
  const idParam = { name: 'id', in: 'path' as const, required: true, type: 'string' };
  const kindParam = { name: 'kind', in: 'path' as const, required: true, type: 'string' };
  const requiredQuery = { name: 'from', in: 'query' as const, required: true, type: 'string' };
  const optionalQuery = { name: 'count', in: 'query' as const, required: false, type: 'integer' };
  const named = { requestBodySchema: 'CalculateRequestSchema' };
  const inline = {
    inlineRequestBody: { zodSchema: 'z.object({ ids: z.array(z.string()) })', tsType: '{ ids: string[] }' },
  };

  const shapes: Record<string, Partial<OperationInfo>> = {
    none: {},
    optionalQuery: { parameters: [optionalQuery] },
    requiredQuery: { parameters: [requiredQuery] },
    mixedQuery: { parameters: [optionalQuery, requiredQuery] },
    onePath: { parameters: [idParam] },
    twoPaths: { parameters: [idParam, kindParam] },
    pathAndQuery: { parameters: [idParam, optionalQuery] },
    requiredBody: { ...named, requestBodyRequired: true },
    optionalBody: { ...named, requestBodyRequired: false },
    requiredInlineBody: { ...inline, requestBodyRequired: true },
    optionalInlineBody: { ...inline, requestBodyRequired: false },
    arrayBody: { ...named, isArrayBody: true, requestBodyRequired: false },
    pathAndBody: { parameters: [idParam], ...named, requestBodyRequired: false },
    queryAndBody: { parameters: [optionalQuery], ...named, requestBodyRequired: false },
  };

  function schemaArgument(query: OperationInfo, name: string): string {
    const parsed: ParsedSpec = { operations: [query], tags: [query.tag] };
    const file = generateRemoteFunctions(parsed, config, clientInDeclarationOrder(parsed)).get(
      'foods.generated.remote.ts'
    );
    const declaration = file?.match(/export const \w+ = query(?:\.batch)?\(([\s\S]*?)\s*async \(/);
    if (!declaration) throw new Error(`${name}: no query in the generated file`);
    return declaration[1].replace(/,$/, '');
  }

  for (const [name, overrides] of Object.entries(shapes)) {
    it(`names \`undefined\` exactly when the ${name} query takes no argument or an optional one`, () => {
      const target = op({
        operationId: 'Foods_GetThing',
        clientPropertyName: 'foodsV4',
        method: overrides.requestBodySchema || overrides.inlineRequestBody ? 'post' : 'get',
        ...overrides,
      });
      const command = op({
        operationId: 'Foods_Change',
        remoteType: 'command',
        parameters: [idParam, kindParam],
      });

      const [fixedKey] = refreshThunks(command, [{ operation: target, localName: 'target' }], shapeOf);
      const schema = schemaArgument(target, name);
      const optional = schema === '' || schema.endsWith('.optional()');

      expect(fixedKey === '() => target(undefined).refresh()').toBe(optional);
    });
  }
});

describe('how a mutation reaches its path parameters', () => {
  const idParam = { name: 'id', in: 'path' as const, required: true, type: 'string' };
  const countParam = { name: 'count', in: 'query' as const, required: false, type: 'integer' };
  const body = { requestBodySchema: 'ChangeRequestSchema', requestBodyRequired: true };

  const shapes: Record<string, Partial<OperationInfo>> = {
    pathOnly: { parameters: [idParam] },
    pathAndQuery: { parameters: [idParam, countParam] },
    pathAndBody: { parameters: [idParam], ...body },
    pathQueryAndBody: { parameters: [idParam, countParam], ...body },
  };

  const target = op({
    operationId: 'Foods_GetThing',
    parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }],
  });

  for (const [name, overrides] of Object.entries(shapes)) {
    it(`passes the ${name} mutation's id as its generated handler binds it`, () => {
      const command = op({
        operationId: 'Foods_Change',
        remoteType: 'command',
        clientPropertyName: 'foodsV4',
        method: 'post',
        ...overrides,
      });
      const parsed: ParsedSpec = { operations: [command], tags: [command.tag] };
      const file = generateRemoteFunctions(parsed, config, clientInDeclarationOrder(parsed)).get(
        'foods.generated.remote.ts'
      )!;
      const bound = file.match(/async \((\{[^}]*\}|\w+)\) =>/)![1];
      const reachesId = bound.includes('id') ? 'id' : `${bound}.id`;

      const [fixedKey] = refreshThunks(command, [{ operation: target, localName: 'target' }], shapeOf);

      expect(fixedKey).toBe(`() => target(${reachesId}).refresh()`);
    });
  }
});
