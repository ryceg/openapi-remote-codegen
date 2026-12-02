import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveConfig } from '../config.js';
import { locateClientSource, readClientSignatures } from '../utils/nswag-client.js';

/** The shape NSwag's Fetch template writes, trimmed to what the reader has to step over. */
const CLIENT_SOURCE = `/* eslint-disable */
export class FlagRulesClient {
    private http: { fetch(url: RequestInfo, init?: RequestInit): Promise<Response> };
    private baseUrl: string;
    protected jsonParseReviver: ((key: string, value: any) => any) | undefined = undefined;

    constructor(baseUrl?: string, http?: { fetch(url: RequestInfo, init?: RequestInit): Promise<Response> }) {
        this.http = http ? http : window as any;
        this.baseUrl = baseUrl ?? "";
    }

    /**
     * Preview a rule
     */
    previewFlagRule(comparison: FlagRuleComparison, value: number, dataset?: string | undefined, field?: string | undefined, days?: number | null | undefined, teamId?: string | null | undefined, signal?: AbortSignal): Promise<FlagRulePreview> {
        let url_ = this.baseUrl + "/api/v4/me/flag-rules/preview?";
        if (comparison === undefined || comparison === null)
            throw new globalThis.Error("The parameter 'comparison' must be defined and cannot be null.");
        url_ = url_.replace(/[?&]$/, "");
        return this.http.fetch(url_, { method: "GET", signal }).then((_response: Response) => {
            return this.processPreviewFlagRule(_response);
        });
    }

    protected processPreviewFlagRule(response: Response): Promise<FlagRulePreview> {
        return Promise.resolve<FlagRulePreview>(null as any);
    }

    setLabels(id: string, labels: { [key: string]: string; }, tags?: (string | null)[] | undefined, signal?: AbortSignal): Promise<{ [key: string]: string; }> {
        return null as any;
    }

    getAll(signal?: AbortSignal): Promise<FlagRule[]> {
        return null as any;
    }
}

export class FlagRule implements IFlagRule {
    id?: string;

    constructor(data?: IFlagRule) {
    }

    init(_data?: any) {
    }

    static fromJS(data: any): FlagRule {
        return null as any;
    }

    toJSON(data?: any) {
        return data;
    }
}
`;

describe('readClientSignatures', () => {
  it('reads each method parameter names in the order the method declares them', () => {
    const client = readClientSignatures(CLIENT_SOURCE);

    expect(client.get('FlagRulesClient.previewFlagRule'))
      .toEqual(['comparison', 'value', 'dataset', 'field', 'days', 'teamId']);
  });

  it('does not split a parameter whose type holds commas or brackets', () => {
    const client = readClientSignatures(CLIENT_SOURCE);

    expect(client.get('FlagRulesClient.setLabels')).toEqual(['id', 'labels', 'tags']);
  });

  it('leaves out the abort signal, so a method taking nothing takes no parameters', () => {
    expect(readClientSignatures(CLIENT_SOURCE).get('FlagRulesClient.getAll')).toEqual([]);
  });

  it('reads only client methods, not constructors, response processors or DTO members', () => {
    const client = readClientSignatures(CLIENT_SOURCE);

    expect([...client.keys()].sort()).toEqual([
      'FlagRulesClient.getAll',
      'FlagRulesClient.previewFlagRule',
      'FlagRulesClient.setLabels',
    ]);
  });

  it('reads the declarations tsc emits for the client', () => {
    const declarations = `export declare class FlagRulesClient {
    private http;
    constructor(baseUrl?: string, http?: {
        fetch(url: RequestInfo, init?: RequestInit): Promise<Response>;
    });
    previewFlagRule(comparison: FlagRuleComparison, value: number, dataset?: string | undefined, signal?: AbortSignal): Promise<FlagRulePreview>;
    protected processPreviewFlagRule(response: Response): Promise<FlagRulePreview>;
}
`;

    expect(readClientSignatures(declarations).get('FlagRulesClient.previewFlagRule'))
      .toEqual(['comparison', 'value', 'dataset']);
  });

  it('reads a signature a formatter wrapped over several lines', () => {
    const wrapped = `export class FlagRulesClient {
  previewFlagRule(
    comparison: FlagRuleComparison,
    value: number,
    signal?: AbortSignal,
  ): Promise<FlagRulePreview> {
    return null as any;
  }
}
`;

    expect(readClientSignatures(wrapped).get('FlagRulesClient.previewFlagRule')).toEqual(['comparison', 'value']);
  });

  it('reads past a block or line comment on a parameter, and a comma or quote inside one', () => {
    const commented = `export class SearchClient {
  search(term: string, /* deprecated, use "q" */ limit?: number, offset?: number /* it's paged */, signal?: AbortSignal): Promise<void> {
    return null as any;
  }
  find(
    a: string, // the first, really
    // b is optional
    b?: string,
  ): Promise<void> {
    return null as any;
  }
}
`;
    const client = readClientSignatures(commented);

    expect(client.get('SearchClient.search')).toEqual(['term', 'limit', 'offset']);
    expect(client.get('SearchClient.find')).toEqual(['a', 'b']);
  });

  it('throws, naming the class, method and parameter, rather than drop one it cannot read', () => {
    const destructured = `export class SearchClient {
  search(term: string, { limit, offset }: Paging, signal?: AbortSignal): Promise<void> {
    return null as any;
  }
}
`;

    expect(() => readClientSignatures(destructured))
      .toThrow("Could not read the parameter '{ limit, offset }: Paging' of SearchClient.search");
  });

  it('throws on an abort signal before the last parameter, rather than drop it and shift the rest', () => {
    const signalFirst = `export class SearchClient {
  search(term: string, signal: AbortSignal, limit?: number): Promise<void> {
    return null as any;
  }
}
`;

    expect(() => readClientSignatures(signalFirst))
      .toThrow('SearchClient.search in the NSwag client takes an AbortSignal before its last parameter');
  });
});

describe('locateClientSource', () => {
  function withDir(run: (dir: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'remote-codegen-client-'));
    try {
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('resolves a relative nswagClientPath from the ApiClient wrapper to its .ts source', () => {
    withDir(dir => {
      mkdirSync(join(dir, 'src/lib/api/generated'), { recursive: true });
      writeFileSync(join(dir, 'src/lib/api/generated/api-client.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({}), dir)).toBe(join(dir, 'src/lib/api/generated/api-client.ts'));
    });
  });

  it('resolves a package nswagClientPath through its exports', () => {
    withDir(dir => {
      const pkg = join(dir, 'node_modules/@acme/api-client');
      mkdirSync(join(pkg, 'src'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@acme/api-client', exports: { '.': './src/client.ts' } }));
      writeFileSync(join(pkg, 'src/client.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({ nswagClientPath: '@acme/api-client' }), dir))
        .toBe(join(pkg, 'src/client.ts'));
    });
  });

  it('resolves a package whose exports offer only types and import conditions', () => {
    withDir(dir => {
      const pkg = join(dir, 'node_modules/@acme/esm-client');
      mkdirSync(join(pkg, 'dist'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({
        name: '@acme/esm-client',
        type: 'module',
        exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
      }));
      writeFileSync(join(pkg, 'dist/index.js'), 'export {};');
      writeFileSync(join(pkg, 'dist/index.d.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({ nswagClientPath: '@acme/esm-client' }), dir))
        .toBe(join(pkg, 'dist/index.d.ts'));
    });
  });

  it('resolves a package whose require target has no source beside it by its types entry', () => {
    withDir(dir => {
      const pkg = join(dir, 'node_modules/@acme/split-client');
      mkdirSync(join(pkg, 'cjs'), { recursive: true });
      mkdirSync(join(pkg, 'types'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({
        name: '@acme/split-client',
        exports: { '.': { types: './types/index.d.ts', require: './cjs/index.js', import: './esm/index.js' } },
      }));
      writeFileSync(join(pkg, 'cjs/index.js'), 'module.exports = {};');
      writeFileSync(join(pkg, 'types/index.d.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({ nswagClientPath: '@acme/split-client' }), dir))
        .toBe(join(pkg, 'types/index.d.ts'));
    });
  });

  it('resolves a package with no types condition to the declarations beside its import target', () => {
    withDir(dir => {
      const pkg = join(dir, 'node_modules/@acme/dual-client');
      mkdirSync(join(pkg, 'cjs'), { recursive: true });
      mkdirSync(join(pkg, 'esm'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({
        name: '@acme/dual-client',
        exports: { '.': { require: './cjs/index.js', import: './esm/index.js' } },
      }));
      writeFileSync(join(pkg, 'cjs/index.js'), 'module.exports = {};');
      writeFileSync(join(pkg, 'esm/index.js'), 'export {};');
      writeFileSync(join(pkg, 'esm/index.d.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({ nswagClientPath: '@acme/dual-client' }), dir))
        .toBe(join(pkg, 'esm/index.d.ts'));
    });
  });

  it('reads nswagClientSource from the working directory when it is set', () => {
    withDir(dir => {
      writeFileSync(join(dir, 'client.d.ts'), CLIENT_SOURCE);

      expect(locateClientSource(resolveConfig({ nswagClientSource: 'client.d.ts' }), dir)).toBe(join(dir, 'client.d.ts'));
    });
  });

  it('fails, naming the setting, when the client cannot be found', () => {
    withDir(dir => {
      expect(() => locateClientSource(resolveConfig({}), dir)).toThrow(/Set nswagClientSource/);
    });
  });
});
