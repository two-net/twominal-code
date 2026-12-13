// Instead of `lodash.throttle`, which VS Code lists as needed only while
// building, so that it is not among what is fetched. Runs at once, and then at
// most once in `wait` milliseconds, with what was asked for last.

module.exports = (run, wait) => {
  let timer;
  let last;
  const next = () => {
    timer = last && setTimeout(next, wait);
    const args = last;
    last = undefined;
    if (args) run(...args);
  };
  return (...args) => {
    last = args;
    if (timer === undefined) next();
  };
};
