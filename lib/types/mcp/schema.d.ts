/**
 * The dsh parameter shorthand as standard JSON Schema.
 *
 * dsh tools mark a required property ON the property (`{ type: 'string', required: true }`); JSON Schema lists required
 * properties on the enclosing object (`required: ['url']`). MCP clients validate and show tool inputs as JSON Schema, so
 * every action schema is converted at this one boundary, recursively for nested objects and array items.
 * @module web-search-pro/mcp/schema
 */
export interface JsonSchemaObject {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
    [key: string]: unknown;
}
/** Convert a dsh parameter map (`{ name: node }`) into a JSON Schema object. */
export declare function toJsonSchema(shorthand: Record<string, unknown>): JsonSchemaObject;
/** One node: drops the boolean `required` flag, converts `properties` (whose flags become this node's `required`) and `items`. */
export declare function convertNode(node: unknown): unknown;
