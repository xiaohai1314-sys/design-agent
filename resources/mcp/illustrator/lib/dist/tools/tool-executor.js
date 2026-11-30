import { executeJsx, executeJsxHeavy } from '../executor/jsx-runner.js';
import { resolveCoordinateSystem } from './session.js';
function ensureToolParams(params) {
    if (params && typeof params === 'object' && !Array.isArray(params)) {
        return params;
    }
    return {};
}
export function formatToolResult(result) {
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}
export async function executeToolJsx(jsxCode, params, options) {
    const baseParams = ensureToolParams(params);
    const resolvedParams = options?.resolveCoordinate
        ? { ...baseParams, coordinate_system: await resolveCoordinateSystem(baseParams.coordinate_system) }
        : baseParams;
    const result = options?.heavy
        ? await executeJsxHeavy(jsxCode, resolvedParams)
        : await executeJsx(jsxCode, resolvedParams, { activate: options?.activate ?? false });
    return formatToolResult(result);
}
//# sourceMappingURL=tool-executor.js.map