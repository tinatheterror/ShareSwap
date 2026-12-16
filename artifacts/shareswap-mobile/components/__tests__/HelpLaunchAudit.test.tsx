import React, { act } from "react";
import renderer from "react-test-renderer";

// The Help screen as it launches: holds, courier, Pro and games are off, and the answers match the current rules (docs/post-launch.md).
jest.mock("expo-router", () => ({ useRouter: () => ({ navigate: jest.fn(), push: jest.fn() }), useLocalSearchParams: () => ({}) }));
jest.mock("lucide-react-native", () => new Proxy({ __esModule: true }, { get: (target, prop) => (prop in target ? (target as never)[prop] : () => null) }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({ background: "#fff", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd", primary: "#0d9488" }) }));
jest.mock("@/context/OnboardingContext", () => ({ useOnboarding: () => ({ replay: jest.fn() }) }));

import HelpScreen from "../../app/help";

const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<HelpScreen />); });
  trees.push(tree);
  return tree;
}

/** Opens every question, so closed answers are read too. */
async function openAll(tree: renderer.ReactTestRenderer) {
  for (let pass = 0; pass < 3; pass++) {
    const closed = tree.root.findAll((n) => n.props.accessibilityRole === "button" && n.props.accessibilityState?.expanded === false && typeof n.props.onPress === "function");
    if (!closed.length) break;
    for (const node of closed) await act(async () => { node.props.onPress(); });
  }
  return textOf(tree.root);
}

/** Opens one question and returns the whole page's text. */
async function openOne(question: string) {
  const tree = await mount();
  const header = tree.root.findAll((n) => n.props.accessibilityRole === "button" && typeof n.props.onPress === "function" && textOf(n).includes(question))[0];
  await act(async () => { header.props.onPress(); });
  return textOf(tree.root);
}

test("Help mentions no hidden feature anywhere", async () => {
  const all = await openAll(await mount());
  expect(all.length).toBeGreaterThan(5000);
  expect(all.replace(/fine print games/gi, "")).not.toMatch(/\bgames\b/i); // "No fine print games" is a tagline, not the Games feature
  expect(all).not.toMatch(/sponsored game|daily play limit/i);
  expect(all).not.toMatch(/courier|uber direct|coming soon/i);
  expect(all).not.toMatch(/\bPro\b/);
  expect(all).not.toMatch(/deposit hold|hold on your card|uses a hold|it's a hold/i);
});

test("a claim opens from 24 hours overdue, gets 48 hours to answer, and never changes the owner's rental earnings", async () => {
  const text = await openOne("Does an overdue return automatically settle the security deposit?");
  expect(text).toContain("once the item is 24 hours overdue");
  expect(text).toContain("The borrower has 48 hours to respond");
  expect(text).toContain("the owner keeps their rental earnings either way");
});

test("unpaid requests: 48 hours, reminders at 24 and 6, refunds in 5–10 business days", async () => {
  const text = await openOne("What happens if I don't pay after my request is accepted?");
  expect(text).toContain("48 hours from acceptance");
  expect(text).toContain("24 hours and 6 hours before");
  expect(text).toContain("owner cancels or blocks you");
  expect(text).toContain("5–10 business days");
});

test("extensions: borrows free before or after due; rentals paid only if accepted, before the deadline, not refunded once applied", async () => {
  const text = await openOne("Can I extend a borrow or a rental?");
  expect(text).toContain("free, before or after the due time");
  expect(text).toContain("1, 2 or 3 extra days, once per request, and they accept or decline");
  expect(text).toContain("the request is declined for you: at the return deadline if you asked before it, or 24 hours after you asked if you asked late (borrows only)");
  expect(text).toContain("daily rate");
  expect(text).toContain("only if the owner accepts, and only before the return deadline");
  expect(text).toContain("an extension charge isn't refunded");
});

test("Notify me is a one-time alert", async () => {
  expect(await openOne('What does "Notify me" do?')).toContain("one alert when it is available again");
});

test("plans: Free with no rental platform fee until June 2027, Member through the stores in the apps and by card on the web", async () => {
  const text = await openOne("What are the plans?");
  expect(text).toContain("3 borrows per month");
  expect(text).toContain("no platform fee on rentals until June 1, 2027");
  expect(text).toContain("App Store or Google Play");
  expect(text).toContain("on the website you pay by card");
});

test("trust points, and only an owner cancelling after payment loses 5", async () => {
  let text = await openOne("How do I build my trust score?");
  expect(text).toContain("(+10 each)");
  expect(text).toContain("(+20)");
  expect(text).toContain("(+25 to +40)");
  text = await openOne("What can lower my trust score?");
  expect(text).toContain("An owner cancelling a borrow or rental after the other person has paid (−5)");
  expect(text).not.toContain("Cancelling after a transaction is accepted");
});

test("earnings are available after handoff once 3 days have passed since payment, cashed out through Stripe", async () => {
  const text = await openOne("How do I get my rental earnings paid out?");
  expect(text).toContain("available after handoff, once 3 days have passed since payment");
  expect(text).toContain("through Stripe");
  expect(text).toContain("Payouts usually take 2–3 business days after you cash out; your first payout may take longer");
  expect(text).not.toContain("will be deposited to your bank within");
  expect(text).toContain("no platform fee on rentals until June 1, 2027");
  expect(text).toContain("5% platform fee");
  expect(text).toContain("you keep your rental earnings either way");
});

test("the in-person deposit card is borrows only, no fee, and says in-app deposits are the protected ones", async () => {
  const text = await openOne("How are trust deposits calculated?");
  expect(text).toContain("In Person (borrows only, no fee)");
  expect(text).toContain("In-app deposits are protected by ShareSwap. In-person deposits are between you and the other person.");
  expect(text).not.toContain("Same protections");
});
