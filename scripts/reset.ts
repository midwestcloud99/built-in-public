// Deletes local synthetic data. Refuses while anything may be using it, and if it is not the platform's. See folder.ts.
import { FOLDER, reset, whyNotExternal } from './folder.ts';
// It would delete the folder of the database on this computer, which is not the one the platform is set to use.
const no = whyNotExternal(process.env, 'npm run db:reset', 'deletes the data of the database on this computer');
if (no) { console.error(no); process.exit(1); }
try { console.log(reset(FOLDER)); } catch (e) { console.error((e as Error).message); process.exit(1); }
