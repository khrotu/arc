document.getElementById("load-time").textContent = new Date().toLocaleTimeString();

document.getElementById("submit-btn").addEventListener("click", () => {
  const name = document.getElementById("name").value || "Guest";
  const action = document.getElementById("action").value;
  let output = "";

  switch (action) {
    case "greet":
      output = `Hello, ${name}! Welcome to the Arc playground.`;
      break;
    case "count":
      output = `Name "${name}" has ${name.length} characters.`;
      break;
    case "validate":
      output = name.length < 2
        ? "Name is too short."
        : "Name is valid.";
      break;
  }

  document.getElementById("output").textContent = output;
  document.getElementById("message").textContent = "Form submitted!";
});

// Console target: browser.console should show this after the click.
document.getElementById("console-btn").addEventListener("click", () => {
  console.log("Arc playground console ping");
  console.warn("Arc playground console warning");
});

// Network target: browser.network should show this request after the click.
// browser.intercept can mock it; the page renders whatever the server returns.
document.getElementById("fetch-btn").addEventListener("click", async () => {
  const out = document.getElementById("fetch-output");
  try {
    const res = await fetch("https://httpbin.org/json");
    const text = await res.text();
    out.textContent = `HTTP ${res.status}: ${text.slice(0, 200)}`;
  } catch (e) {
    out.textContent = `Fetch failed: ${e.message}`;
  }
});

// Hover target: browser.hover should flip the status text.
document.getElementById("hover-target").addEventListener("mouseenter", () => {
  document.getElementById("hover-status").textContent = "Hovered!";
});

// Drag target: browser.drag from #drag-source to #drag-target should flip the status.
document.getElementById("drag-source").addEventListener("dragstart", (e) => {
  e.dataTransfer.setData("text/plain", "drag-source");
});
document.getElementById("drag-target").addEventListener("dragover", (e) => {
  e.preventDefault();
});
document.getElementById("drag-target").addEventListener("drop", (e) => {
  e.preventDefault();
  document.getElementById("drag-status").textContent = "Dropped!";
});

// Dialog target: set handling via browser.dialog, then click and read #dialog-status.
document.getElementById("dialog-btn").addEventListener("click", () => {
  const answer = confirm("Proceed with the playground action?");
  document.getElementById("dialog-status").textContent = answer ? "Dialog accepted." : "Dialog dismissed.";
});

// Delayed content: browser.waitFor selector="#delayed" should resolve ~2s after load.
setTimeout(() => {
  const el = document.createElement("p");
  el.id = "delayed";
  el.textContent = "Delayed content loaded.";
  document.getElementById("delayed-placeholder").replaceWith(el);
}, 2000);
