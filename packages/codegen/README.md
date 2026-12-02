# openapi-remote-codegen

TypeScript CLI and library that generates type-safe SvelteKit remote functions from OpenAPI specs annotated with `x-remote-*` extensions.

## Installation

```bash
npm install -D openapi-remote-codegen
```

## Zero-Config Usage

If your OpenAPI spec lives at `./openapi.json`, just run:

```bash
npx openapi-remote-codegen
```

The generator reads the spec, finds operations annotated with `x-remote-type`, and writes generated files to `./src/lib/api/generated/`.

## Configuration

Create a `remote-codegen.config.ts` (or `.js` / `.mjs`) in your project root:

```ts
import { defineConfig } from 'openapi-remote-codegen/config';

export default defineConfig({
  openApiPath: './openapi.json',
  outputDir: './src/lib',
});
```

### Config Reference

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `openApiPath` | `string` | `'./openapi.json'` | Path to the OpenAPI spec JSON file |
| `outputDir` | `string` | `'./src/lib'` | Base output directory for generated files |
| `remoteFunctionsOutput` | `string` | `'api/generated'` | Subdirectory within `outputDir` for remote function files |
| `apiClientOutput` | `string` | `'api/api-client.generated.ts'` | Path within `outputDir` for the ApiClient wrapper |
| `clientAccess` | `string` | `'getRequestEvent().locals.apiClient'` | Expression to access the API client in generated functions |
| `nswagClientPath` | `string` | `'./generated/api-client'` | Path to the NSwag-generated client module |
| `nswagClientSource` | `string` | `nswagClientPath`, resolved | The client's `.ts` source or `.d.ts` declarations, read to bind each call's arguments by name (see below) |
| `dateTimeType` | `'Date' \| 'string'` | `'Date'` | How the client represents `format: date-time`; match NSwag's own `dateTimeType` (see below) |
| `typedSchemas` | `boolean` | `false` | The Zod schemas are typed to the API types, so bodies reach the client uncast (see below) |
| `imports` | `ImportPaths` | See below | Module paths used in generated `import` statements |
| `errorHandling` | `ErrorHandling` | See below | Templates for generated `catch` blocks |

### `imports`

| Key | Default | Description |
|-----|---------|-------------|
| `server` | `'$app/server'` | Module providing `query`, `command`, `form`, `getRequestEvent` |
| `kit` | `'@sveltejs/kit'` | Module providing `error`, `redirect` |
| `types` | `'$app/server'` | Module providing `RemoteFormInput`. Set `'@sveltejs/kit'` for SvelteKit 2 |
| `schemas` | `'#lib/api/generated/schemas.js'` | Module providing Zod schemas |
| `apiTypes` | `'$api'` | Module providing API types and enums |
| `zod` | `'zod'` | Zod module |

### `errorHandling`

| Key | Default | Description |
|-----|---------|-------------|
| `on401` | Redirect to `/auth/login` | Code to execute on 401. Queries cannot read `event.url` in SvelteKit 3, so the default carries no return address |
| `on403` | `error(403, remoteErrorMessage(err, 'Forbidden'))` | Code to execute on 403 |
| `on500` | `translateRemoteError(err, 'Failed to ...')` | Function taking a human-readable name and the log statement, returns code for every other status (see below) |
| `forwardStatuses` | `[400, 409, 429]` | Statuses `translateRemoteError` rethrows as themselves rather than as a 500 |
| `imports` | `[]` | Import lines emitted into every remote file, for helpers the arms call |

`remoteErrorMessage` and `translateRemoteError` come from `remote-error.generated.ts`,
emitted next to the remote functions and imported automatically by any arm that calls
them. They read the server's own reason out of the thrown value — a generated HTTP
client hands the response body over unparsed, and puts a fixed string of its own in
`message` — trying each place the body might be (`result`, `response`, `body`) and
preferring, within one, `errors` (flattened), `error`, `detail`, `title`, `message`.
`translateRemoteError` passes that reason on only with a forwarded status; every other
status collapses to a 500 carrying the arm's fallback, so a failure the API did not
write for the user cannot narrate itself to them. Overriding both arms with code that
calls neither helper suppresses the module.

Every catch block logs the error with `console.error` before the `on500` arm, so a
status the arm forwards and the page expects, a 404 say, is logged too. `on500` is handed
that log statement as its second argument: place it in the branch that handles an
unexpected error, and only that branch logs. The statement must appear verbatim. An arm
that leaves it out, or that transforms it (`logError.replace('console.error',
'logger.error')`), gets the default log ahead of the arm as well, as before.

```ts
on500: (functionName, logError) =>
  `if (status === 404) throw error(404, 'Not found');\n` +
  `    ${logError};\n` +
  `    throw error(500, 'Failed to ${functionName}')`,
```

### `nswagClientSource`

NSwag orders a client method's parameters its own way: with `generateOptionalParameters`
the required ones come first. So each generated call binds its arguments to the method's
parameters by name, read from the client's TypeScript, rather than passing them in the
order the operation declares them. A path or query parameter binds to the parameter of
its own name with the first letter lowered, and the body to its `x-name` (`body` when it
has none). An operation whose values and the method's parameters do not match name for
name fails generation, naming both.

By default the client is found by resolving `nswagClientPath` from the ApiClient wrapper,
as its import is, to a `.ts` or `.d.ts` file, or failing that to the one beside the package's
`types` entry. Set `nswagClientSource` (relative to the
working directory) when that import does not lead to the TypeScript.

### `dateTimeType`

Set it to the NSwag client's `dateTimeType`. With `'Date'`, date-time parameters are
validated with `z.coerce.date()` and handed to the client as a `Date`. With `'string'`,
they are validated with `z.iso.datetime({ offset: true })` and handed on as the ISO text
the caller sent, so the client's `"" + value` query concatenation carries ISO 8601 rather
than `Date#toString()`. `'string'` needs Zod 4. It shapes inline request bodies too
(`Guid[]`-style arrays and dictionaries of date-times).

### `typedSchemas`

Turn it on when every schema in `imports.schemas` has the output type of the API type
it validates, e.g. `FooSchema = z.object({...}) satisfies z.ZodType<Foo>`. Request bodies
then reach the client as `request` rather than `request as Foo`, and `form()` schemas go
through a `formCoerce` typed to the schema's output rather than `formCoerce(FooSchema) as
any`, so a form handler's argument is typed. An omitted optional body is still replaced
with `{}` and cast, because the client's type may require fields an empty body lacks.
Leave it off for schemas that infer `unknown`, such as `z.fromJSONSchema()` output: with it
on, any schema whose output differs from its API type becomes a type error at the call.

### Upgrading to 0.10.0

- Each generated call binds its arguments to the NSwag client method's parameters by
  name (see `nswagClientSource`), so the CLI needs the client's TypeScript to be there
  when it runs. A call whose operation declares a required parameter after an optional
  one now passes each value to the right parameter.
- An operation with a request body and query parameters passes the query parameters.
  Earlier versions dropped them, from the schema and the call alike. With no path
  parameter they dropped the body too, and generated `method()` with no schema.
- `on500` takes the log statement as a second argument. An arm that ignores it keeps the
  output it had.
- `generateRemoteFunctions` takes the client signatures as a third argument, from
  `readClientSignatures`.
- A request body given as a `$ref` to `components/requestBodies` is read through the
  reference. A JSON body gets its schema and is passed to the client, where 0.9.2
  generated a call with no body; an `IFormFile` multipart body generates the file-upload `form()`
  function, and a url-encoded one the raw-fetch function.

Binding by name is strict, and generation fails outright, naming the operation and the
client method, where 0.9.2 generated a call that could be wrong. These setups now fail:

- An operation with a **header or cookie parameter**. The generator supplies neither, so
  the client method's parameter has no value.
- An operation with a parameter given as a `$ref` to `components/parameters`. The parser
  does not follow it, so the client method's parameter has no value. NSwag's documents
  inline their parameters.
- A client from an NSwag template whose methods take a trailing extra other than
  `AbortSignal`, such as Axios's `cancelToken` or Angular's `httpContext`. Only the
  trailing `AbortSignal` is left out of the signature, so the extra has no value. An
  `AbortSignal` before the last parameter fails too.
- An operation whose request body the parser does not model (neither a named schema nor
  an inline one), while the client method takes a body.
- A client the reader cannot find methods in. It expects NSwag's TypeScript Fetch-style
  `export class` output, with each method's return type on the line its parameters close
  on. A client inside `export namespace`, a class that is not exported, or a signature
  whose return type wraps to the next line reads as having no methods. A parameter it
  cannot read, a destructured one say, fails with the parameter named.

There is no per-operation opt-out. A client in another shape needs `nswagClientSource`
to point at a Fetch-style `.ts` or `.d.ts` that matches it, or a 0.9.2 pin.

### Upgrading to 0.8.0

Output changes for every project, whatever the config:

- A query whose params include a required one takes a **required** params object and
  reads `params.x`. Earlier versions made the object optional and read `params?.x`, which handed
  `undefined` to a client parameter typed as required. A caller that omitted the object
  for such a query now fails to type-check, as it would have failed at the server.
- `error` and `redirect` are imported from `imports.kit` only by files that call them.
  Command- and form-only files no longer import an unused `redirect`.
- DTO types are imported only when the file names them.

`dateTimeType` and `typedSchemas` are new and default to the 0.7.0 behaviour.

### Upgrading to 0.7.0

The **default** `on500` changed. 0.6.0 collapsed every non-401/403 status into
`error(500, 'Failed to X')`; 0.7.0 rethrows `forwardStatuses` (400, 409, 429) under
their own status with the message the response body carried, and the default `on403`
now carries the body's reason rather than a bare `'Forbidden'`.

Projects that override both `on403` and `on500` keep the output they had, with one
exception: operations that generate a raw fetch (file uploads and
`application/x-www-form-urlencoded`) now put the response body on the thrown error as
`err.response`, and their `console.error` label names the client method rather than the
exported function name.

`@sveltejs/kit` is a peer dependency from 0.7.0 — the emitted module imports `error`
from it, and relies on it throwing.

### SvelteKit 2

From 0.9.0 the defaults target SvelteKit 3. A SvelteKit 2 project sets three of them back:

```ts
export default defineConfig({
  imports: {
    // SvelteKit 2 declares RemoteFormInput in @sveltejs/kit, not $app/server.
    types: '@sveltejs/kit',
    // SvelteKit 2 has the $lib alias, not #lib subpath imports.
    schemas: '$lib/api/generated/schemas',
  },
  errorHandling: {
    // SvelteKit 2 lets a query read event.url, so the login redirect can carry a return address.
    on401: (kind) =>
      kind === 'query'
        ? 'const { url } = getRequestEvent(); throw redirect(302, `/auth/login?returnUrl=${encodeURIComponent(url.pathname + url.search)}`)'
        : "throw error(401, 'Unauthorized')",
  },
});
```

## CLI Flags

```bash
npx openapi-remote-codegen [options]

Options:
  --config <path>    Path to config file (skips auto-discovery)
```

### Config File Discovery

When `--config` is not provided, the CLI looks for these files in the current directory (first match wins):

1. `remote-codegen.config.ts`
2. `remote-codegen.config.js`
3. `remote-codegen.config.mjs`

If none are found, all defaults apply.

## Generated Output

The generator produces one file per OpenAPI tag (e.g., `foods.generated.remote.ts`) plus an `index.ts` barrel export, an `api-client.generated.ts` wrapper, and the shared modules the output needs (`remote-error.generated.ts`, and `form-utils.generated.ts` / `invalidation.generated.ts` when forms or invalidation are in play). Files a run no longer emits are deleted from the remote functions directory: any `*.generated.remote.ts`, plus those three shared modules by name. Nothing else is touched, so an output directory shared with other generators is safe.

### Example: Query

```ts
// foods.generated.remote.ts
import { query, getRequestEvent } from '$app/server';
import { error, redirect } from '@sveltejs/kit';
import { remoteErrorMessage, translateRemoteError } from './remote-error.generated.js';

export const getFavorites = query(async () => {
  try {
    const apiClient = getRequestEvent().locals.apiClient;
    return await apiClient.foodsV4.getFavorites();
  } catch (err) {
    const status = (err as any)?.status;
    if (status === 401) { /* redirect to login */ }
    if (status === 403) throw error(403, remoteErrorMessage(err, 'Forbidden'));
    throw translateRemoteError(err, 'Failed to get favorites');
  }
});
```

### Example: Command with Invalidation

```ts
export const createFood = command(async (data: CreateFoodDto) => {
  try {
    const apiClient = getRequestEvent().locals.apiClient;
    return await apiClient.foodsV4.createFood(data);
  } catch (err) {
    // ... error handling
  }
}, { invalidates: [getFavorites] });
```

### Example: File Upload

Operations whose request body is `multipart/form-data` carrying an `IFormFile` always
generate a `form()` remote, whatever `x-remote-type` they declare. A `command()` cannot
carry a file: its arguments are devalue-serialised, and devalue throws on a `File` in the
browser before any request is sent. Callers submit a `<form>` with a file input named
after the field (`file` by default).

```ts
export const upload = form('unchecked', async (data: { file?: File }) => {
  const apiClient = getRequestEvent().locals.apiClient;
  const submitted = data.file;
  if (!submitted) throw error(400, 'No file was submitted');
  // A submitted file arrives as SvelteKit's lazy proxy, which multipart encoders
  // reject; read it into a real File before attaching it.
  const file = new File([await submitted.arrayBuffer()], submitted.name, { type: submitted.type });
  // ... builds FormData and POSTs it through the API client's HTTP client
});
```

```svelte
<form {...upload}>
  <input type="file" name="file" />
  <button>Upload</button>
</form>
```

## Programmatic API

The package also exports its core pipeline for integration into build tools or custom workflows:

```ts
import {
  parseOpenApiSpec,
  generateRemoteFunctions,
  generateApiClient,
  locateClientSource,
  readClientSignatures,
  resolveConfig,
  defineConfig,
} from 'openapi-remote-codegen';
```

```ts
import { readFileSync } from 'fs';
import {
  resolveConfig,
  parseOpenApiSpec,
  generateRemoteFunctions,
  locateClientSource,
  readClientSignatures,
} from 'openapi-remote-codegen';

const config = resolveConfig({ openApiPath: './my-spec.json' });
const spec = JSON.parse(readFileSync(config.openApiPath, 'utf-8'));
const parsed = parseOpenApiSpec(spec, { dateTimeType: config.dateTimeType });
const client = readClientSignatures(readFileSync(locateClientSource(config, process.cwd()), 'utf-8'));
const files = generateRemoteFunctions(parsed, config, client);

for (const [fileName, content] of files) {
  console.log(fileName, content.length);
}
```

### Exported Types

```ts
import type {
  GeneratorConfig,
  UserConfig,
  ImportPaths,
  ErrorHandling,
  DateTimeType,
  ParsedSpec,
  OperationInfo,
  ParameterInfo,
  RemoteType,
  ClientSignatures,
} from 'openapi-remote-codegen';
```

## How It Works

1. **Parse** -- The OpenAPI JSON spec is read and scanned for operations containing `x-remote-type` extension data.
2. **Classify** -- Each annotated operation is classified as a `query`, `command`, or `form` and its parameters, request body schema, and response type are extracted.
3. **Generate** -- Operations are grouped by tag. For each tag, a `.generated.remote.ts` file is emitted with typed wrapper functions. An `ApiClient` wrapper and barrel `index.ts` are also generated.
4. **Write** -- Files are written to the configured output directory. Previously generated files that no longer correspond to a tag are removed.

## License

MIT
