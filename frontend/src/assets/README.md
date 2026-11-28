# Login mascot asset

The login UI directly imports:

    frontend/src/assets/otter-mascot.png

This PNG is a transparent cutout derived from the otter in the user's supplied
branding-panel image. It is not the original full panel or an untouched standalone
source PNG. The built-in imagegen tool was used in background-extraction edit mode.

The React heading, six feature cards and login form remain live frontend elements.
The PNG uses object-fit: contain and is centered without clipping the character.
No placeholder text, emoji, helmet icon or alternate mascot is displayed.

## Extraction prompt

Use case: background-extraction. Asset type: transparent PNG mascot for the existing IT Asset Management System login page. Edit target: the USER-SUPPLIED square red-and-light-pink IT Asset Management System branding panel, which contains a brown otter wearing a yellow construction hard hat, orange safety vest, red shirt, and holding a gray tablet. The unrelated image titled Common UI Icons for Tool 1 is NOT the edit target; ignore it entirely. Primary request: extract ONLY the complete original otter character from the supplied branding panel, including its full helmet, ears, all whiskers, red shirt with white emblem, orange vest, arms and hands, gray tablet with white emblem and subtle cyan glow, legs, feet, and tail. Preserve this exact character's facial expression, pose, proportions, details, colors, original illustration style, and tablet appearance. Do not redesign, invent, substitute, re-pose, or restyle the mascot. Remove all background pixels, the pink circle, waves, dotted orbit, feature cards, text, icons, panel edges, and shadow ellipse on the ground. Output the isolated original character centered on a genuinely transparent background with a small even safety margin around the entire character. Do not crop the helmet, whiskers, tablet, feet, or tail. No extra characters or objects. Do not include any branding-panel text or badges. This is an extraction edit of the provided mascot, not a request for a newly designed otter.
