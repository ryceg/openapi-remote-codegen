import type { OperationInfo } from '../types.js';

/**
 * Get the apiClient property name for an OpenAPI tag using camelCase fallback.
 * Strips version prefixes (e.g., "V4 Trackers" -> "Trackers") and converts to camelCase.
 * Used as fallback when no [ClientPropertyName] attribute is set on the controller.
 */
export function getClientPropertyName(tag: string): string {
  const cleaned = tag.replace(/^V\d+\s*/i, '').replace(/\s+/g, '');
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

/** The NSwag client class an operation belongs to: "Trackers_GetDefinitions" -> "TrackersClient". */
export function getClientClassName(operationId: string): string {
  return `${operationId.split('_')[0]}Client`;
}

/**
 * The client method NSwag names after an operation, without its tag prefix:
 * "Trackers_GetDefinitions" -> "getDefinitions".
 */
export function getMethodName(operationId: string): string {
  const parts = operationId.split('_');
  const name = parts.length > 1 ? parts.slice(1).join('_') : parts[0];
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** The name NSwag gives a client method's parameter: the OpenAPI name with its first letter lowered. */
export function getClientParameterName(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** The client parameter an operation's request body binds to. NSwag names a body without `x-name` `body`. */
export function getClientBodyParameterName(op: Pick<OperationInfo, 'requestBodyName'>): string {
  return getClientParameterName(op.requestBodyName ?? 'body');
}
