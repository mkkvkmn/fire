// A button whose work blocks the page for a moment: it shows the spinner first, then does the work.

export function runBusy(button: HTMLButtonElement | null, work: () => void): void {
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.insertAdjacentHTML("afterbegin", '<span class="spinner" aria-hidden="true"></span>');
  }
  // let the spinner paint before the work blocks the page
  setTimeout(() => {
    try {
      work();
    } finally {
      // the work most often draws the page again without this button; when it failed, the button is there to press again
      if (button) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
        button.querySelector(".spinner")?.remove();
      }
    }
  }, 30);
}
