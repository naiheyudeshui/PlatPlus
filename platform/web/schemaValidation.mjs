// Inline JSON Schema subset for capability calls. Package manifests use the
// canonical full validators on the backend; unsupported service keywords fail.
const keywords = new Set(["$schema", "$id", "title", "description", "default", "type", "enum", "const", "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "pattern", "anyOf", "oneOf"]);
const types = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
export function assertInlineSchema(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || depth > 32) throw new TypeError("Invalid inline service schema");
  for (const key of Object.keys(schema)) if (!keywords.has(key)) throw new TypeError(`Unsupported inline schema keyword: ${key}`);
  if (schema.type && ![schema.type].flat().every((type) => types.has(type))) throw new TypeError("Invalid schema type");
  for (const child of Object.values(schema.properties || {})) assertInlineSchema(child, depth + 1);
  if (typeof schema.additionalProperties === "object") assertInlineSchema(schema.additionalProperties, depth + 1);
  if (schema.items) assertInlineSchema(schema.items, depth + 1);
  for (const key of ["anyOf", "oneOf"]) if (schema[key]) {
    if (!Array.isArray(schema[key]) || !schema[key].length) throw new TypeError("Invalid schema alternatives");
    for (const child of schema[key]) assertInlineSchema(child, depth + 1);
  }
  if (schema.required && (!Array.isArray(schema.required) || !schema.required.every((key) => typeof key === "string"))) throw new TypeError("Invalid required properties");
  if (schema.pattern) new RegExp(schema.pattern, "u");
  return schema;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function validateInlineSchema(schema, value, depth = 0) {
  if (depth > 64) return false;
  const check = (child, item) => validateInlineSchema(child, item, depth + 1);
  if (schema.enum && !schema.enum.some((item) => same(item, value))) return false;
  if (Object.hasOwn(schema, "const") && !same(schema.const, value)) return false;
  if (schema.anyOf && !schema.anyOf.some((child) => check(child, value))) return false;
  if (schema.oneOf && schema.oneOf.filter((child) => check(child, value)).length !== 1) return false;
  if (schema.type && ![schema.type].flat().some((type) => {
    if (type === "null") return value === null;
    if (type === "array") return Array.isArray(value);
    if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    if (type === "integer") return Number.isSafeInteger(value);
    if (type === "number") return typeof value === "number" && Number.isFinite(value);
    return typeof value === type;
  })) return false;
  if (typeof value === "string" && ((schema.minLength !== undefined && [...value].length < schema.minLength) || (schema.maxLength !== undefined && [...value].length > schema.maxLength) || (schema.pattern && !new RegExp(schema.pattern, "u").test(value)))) return false;
  if (typeof value === "number" && (!Number.isFinite(value) || (schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum))) return false;
  if (Array.isArray(value) && ((schema.minItems !== undefined && value.length < schema.minItems) || (schema.maxItems !== undefined && value.length > schema.maxItems) || (schema.items && !value.every((item) => check(schema.items, item))))) return false;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    if (schema.required?.some((key) => !Object.hasOwn(value, key))) return false;
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties || {}, key)) { if (!check(schema.properties[key], item)) return false; }
      else if (schema.additionalProperties === false || (typeof schema.additionalProperties === "object" && !check(schema.additionalProperties, item))) return false;
    }
  }
  return true;
}
