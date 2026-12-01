// The web build's landing page: an address box that opens the viewer.

import { viewerHref } from "./open.js";

const form = document.getElementById("open-form");
const input = document.getElementById("repo");
const error = document.getElementById("repo-error");

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const href = viewerHref(input.value);
  error.hidden = !!href;
  if (href) location.href = href;
  else error.textContent = "That doesn't look like a GitHub or GitLab repository. Try owner/repo or paste its address.";
});
