import { leaveScreen } from "../leaveScreen";

describe("leaveScreen", () => {
  const router = (canGoBack?: boolean) => ({ back: jest.fn(), replace: jest.fn(), ...(canGoBack === undefined ? {} : { canGoBack: jest.fn(() => canGoBack) }) });

  it("goes back when there is a screen to go back to", () => {
    const r = router(true);
    leaveScreen(r);
    expect(r.back).toHaveBeenCalledTimes(1);
    expect(r.replace).not.toHaveBeenCalled();
  });

  it("goes to the fallback (the home tab unless told otherwise) when there is none", () => {
    const r = router(false);
    leaveScreen(r);
    expect(r.back).not.toHaveBeenCalled();
    expect(r.replace).toHaveBeenCalledWith("/(tabs)");
    const other = router(false);
    leaveScreen(other, "/my-shared-items");
    expect(other.replace).toHaveBeenCalledWith("/my-shared-items");
  });

  it("goes back when the router cannot say", () => {
    const r = router();
    leaveScreen(r);
    expect(r.back).toHaveBeenCalledTimes(1);
  });
});
