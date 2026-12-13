/**
 * Whether the "Not enough ShareCoins" sheet offers "Play games". Hidden for launch, even while a sponsored game is active; it comes back
 * after launch with sponsored games (docs/post-launch.md #13). Set to true then, and the sheet shows the row again whenever a game is active.
 */
export const GAMES_IN_EARN_MODAL = false;
export const gamesInEarnModal = () => GAMES_IN_EARN_MODAL;
