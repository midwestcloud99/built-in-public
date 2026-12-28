// Loaded into scripts/start.ts when the demo starts it. The channel to the demo closes when the demo ends, also if it is killed, and then the platform is asked to stop as by Ctrl+C.
const stop = () => void process.kill(process.pid, 'SIGTERM');
process.once('disconnect', stop);
if (process.connected === false) stop();
export {};
