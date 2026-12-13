/**
 * The one switch for every Sponsored Games entry point: the "Play Games" items in the web wallet menus (desktop and phone width), the row on the
 * mobile ShareCoin wallet screen, and the "Play games" route in the "Not enough ShareCoins" sheet (web and mobile). Off for launch, even while a
 * sponsored game is active. Turn it on, in this file and in the other app's, when sponsored games come back (docs/post-launch.md #13): each entry
 * then shows whenever a game is active.
 */
export const GAMES_ENABLED = false;
export const gamesEnabled = () => GAMES_ENABLED;
