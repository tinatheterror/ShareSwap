// Runs before every component test file (jest "components" project).
//
// Every react-test-renderer tree a test creates is unmounted when that test ends. Screens start timers and subscriptions in effects (the Help page
// scrolls a focused answer into view at 150, 500 and 1200 ms, for one); a tree left mounted keeps them alive, and they fire during a later test file
// in the same worker, where an uncaught error is blamed on whatever test is running then. Unmounting runs the effects' own cleanup, so nothing is
// mocked or skipped. A test that already unmounted its tree is unaffected.
const { act } = require("react");
const renderer = require("react-test-renderer");

const mounted = new Set();
const create = renderer.create;
renderer.create = (...args) => {
  const tree = create.apply(renderer, args);
  mounted.add(tree);
  return tree;
};

afterEach(() => {
  const trees = [...mounted];
  mounted.clear();
  for (const tree of trees) {
    try {
      act(() => { tree.unmount(); });
    } catch {
      // Already unmounted, or the test's own mocks no longer allow a clean unmount: nothing left to stop.
    }
  }
});
