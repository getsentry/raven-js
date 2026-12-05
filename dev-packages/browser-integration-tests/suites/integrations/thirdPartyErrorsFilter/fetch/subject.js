// Load the third-party script after init, like a tag manager does.
const script = document.createElement('script');
script.src = 'thirdPartyScript.js';
document.body.appendChild(script);
