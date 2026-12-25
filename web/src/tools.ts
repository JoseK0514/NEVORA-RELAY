/**
 * Whether this build carries the testing tools (the Simulated POS screen and its buttons). They are
 * left out of a release build altogether, not just hidden: `npm run build` drops the code, and
 * `npm run check` fails if any of it is still there. The server has its own switch on top of this.
 */
export const TESTING_TOOLS = import.meta.env.MODE !== 'production';
