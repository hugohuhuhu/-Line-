const loginForm = document.querySelector("#loginForm");
const passwordInput = document.querySelector("#passwordInput");
const loginButton = document.querySelector("#loginButton");
const loginError = document.querySelector("#loginError");

function setSubmitting(isSubmitting) {
  loginButton.disabled = isSubmitting;
  loginButton.textContent = isSubmitting ? "驗證中..." : "進入後台";
}

function showError(message) {
  loginError.hidden = !message;
  loginError.textContent = message || "";
}

async function login(event) {
  event.preventDefault();
  showError("");
  setSubmitting(true);

  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        password: passwordInput.value.trim(),
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.message || `登入失敗 (${response.status})`);
    }

    window.location.href = payload.redirectTo || "/app";
  } catch (error) {
    showError(error.message || "登入失敗，請稍後再試一次。");
    setSubmitting(false);
    passwordInput.focus();
    passwordInput.select();
  }
}

loginForm.addEventListener("submit", (event) => {
  login(event).catch((error) => {
    showError(error.message || "登入失敗，請稍後再試一次。");
    setSubmitting(false);
  });
});

passwordInput.focus();
