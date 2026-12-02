import type { ParsedSpec } from '../../types.js';
import { clientMethodKey, type ClientSignatures } from '../../utils/nswag-client.js';
import {
  getClientBodyParameterName,
  getClientClassName,
  getClientParameterName,
  getMethodName,
} from '../../utils/client-mapping.js';

/**
 * An NSwag client whose every method takes its operation's values in the order
 * the operation declares them: path parameters, query parameters, then the body.
 */
export function clientInDeclarationOrder(parsed: ParsedSpec): ClientSignatures {
  return new Map(parsed.operations.map(op => [
    clientMethodKey(getClientClassName(op.operationId), getMethodName(op.operationId)),
    [
      ...op.parameters.filter(p => p.in === 'path').map(p => getClientParameterName(p.name)),
      ...op.parameters.filter(p => p.in === 'query').map(p => getClientParameterName(p.name)),
      ...(op.requestBodySchema || op.inlineRequestBody ? [getClientBodyParameterName(op)] : []),
    ],
  ]));
}
