export async function copyLobbyCode(code) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(code);
      return true;
    } catch {
      // Browser permissions can also require manual copying.
    }
  }
  window.prompt('Copy this lobby code to share it with your players.', code);
  return false;
}
