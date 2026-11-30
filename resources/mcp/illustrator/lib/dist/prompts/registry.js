import { register as registerQuickLayout } from './quick-layout.js';
import { register as registerPrintPreflightWorkflow } from './print-preflight-workflow.js';
export function registerAllPrompts(server) {
    registerQuickLayout(server);
    registerPrintPreflightWorkflow(server);
}
//# sourceMappingURL=registry.js.map