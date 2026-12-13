/**
 * Process entry of the MCP server (`dsh-web-mcp`). See server.ts.
 * @module web-search-pro/mcp/main
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from "./server.js";
function packageVersion() {
    try {
        const here = path.dirname(fileURLToPath(import.meta.url));
        for (const candidate of [path.join(here, '..', '..', 'package.json'), path.join(here, '..', '..', '..', 'package.json')]) {
            if (fs.existsSync(candidate))
                return JSON.parse(fs.readFileSync(candidate, 'utf8')).version ?? '0.0.0';
        }
    }
    catch { /* fall through */ }
    return '0.0.0';
}
main({ version: packageVersion() }).catch(error => {
    process.stderr.write(`dsh-web-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
//# sourceMappingURL=main.js.map