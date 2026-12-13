/**
 * The dsh parameter shorthand as standard JSON Schema.
 *
 * dsh tools mark a required property ON the property (`{ type: 'string', required: true }`); JSON Schema lists required
 * properties on the enclosing object (`required: ['url']`). MCP clients validate and show tool inputs as JSON Schema, so
 * every action schema is converted at this one boundary, recursively for nested objects and array items.
 * @module web-search-pro/mcp/schema
 */
/** Convert a dsh parameter map (`{ name: node }`) into a JSON Schema object. */
export function toJsonSchema(shorthand) {
    return { type: 'object', ...convertProperties(shorthand) };
}
function convertProperties(shorthand) {
    const properties = {};
    const required = [];
    for (const [name, node] of Object.entries(shorthand)) {
        if (isRecord(node) && node.required === true)
            required.push(name);
        properties[name] = convertNode(node);
    }
    return { properties, ...required.length ? { required } : {} };
}
/** One node: drops the boolean `required` flag, converts `properties` (whose flags become this node's `required`) and `items`. */
export function convertNode(node) {
    if (!isRecord(node))
        return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
        if (key === 'required' && typeof value === 'boolean')
            continue;
        if (key === 'items')
            out.items = convertNode(value);
        else if (key === 'properties' && isRecord(value)) {
            const converted = convertProperties(value);
            out.properties = converted.properties;
            if (converted.required)
                out.required = converted.required;
        }
        else if (key === 'enum' && Array.isArray(value))
            out.enum = [...value];
        else
            out[key] = value;
    }
    return out;
}
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
//# sourceMappingURL=schema.js.map