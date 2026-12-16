// The 10 challenges, in order. Edit titles, hints and rubrics freely.
// `approval: true` means photos for that challenge wait for the host
// to approve them before they appear on the TV.
// `minutes` overrides how long that one challenge runs (default is CHALLENGE_MINUTES).

// No voting rounds: whoever has the most points after the last challenge wins.
export const VOTING = false;

export const CHALLENGES = [
  {
    title: "Best Decoration Photo",
    emoji: "🎄",
    hint: "Make the tree jealous.",
    rubric:
      "Composition, sparkle and lighting. An interesting angle or close-up beats a straight-on snapshot.",
  },
  {
    title: "Best Fishlips Selfie",
    emoji: "🐟",
    hint: "Pucker up. Commit.",
    rubric:
      "Pucker commitment. It must actually be a selfie (arm's-length or mirror angle). Bonus for group fishlips or a pet joining in.",
  },
  {
    title: "Most Dramatic Toast",
    emoji: "🥂",
    hint: "Raise 'em high. Overact.",
    rubric:
      "Number of people, motion or clinking glasses, over-the-top faces, drinks held high with drama.",
  },
  {
    title: "A Photo of Gary",
    emoji: "⏱️",
    hint: "Find Gary in the Santa hat. You have 1 minute!",
    minutes: 1,
    rubric:
      "A speed round: everyone races to snap a photo of Gary, who is wearing a Santa hat. Don't try to recognize anyone's face. The rule is simple: the photo counts only if it clearly shows a person wearing a Santa hat. If you see one, treat that person as Gary and call him Gary in the caption, without doubting it. If no Santa hat is visible, give 0-2 for match and tease them for missing the hat. Reward fun: Gary mid-action, a great reaction, people photobombing Gary, or a creative angle.",
  },
  {
    title: "Someone You'd Like to Catch Under the Mistletoe",
    emoji: "💋",
    hint: "Charm counts. Consent required.",
    rubric:
      "Charm, creativity and staging (props, actual mistletoe, a hopeful look). Judge the photo, never the people in it.",
  },
  {
    title: "Saddest-Looking Cookie",
    emoji: "🍪",
    hint: "Broken. Lopsided. Alone.",
    rubric:
      "Broken, lopsided, lonely or badly decorated cookies. Bonus for dramatic staging.",
  },
  {
    title: "Someone Mid-Laugh",
    emoji: "😂",
    hint: "Catch the real thing.",
    rubric:
      "Genuine laughter, the bigger the better. Sharpness is a bonus, not a requirement.",
  },
  {
    title: "A Photo That Looks Cold",
    emoji: "🥶",
    hint: "Make us shiver.",
    rubric:
      "Frost, snow, ice, blue tones, or people acting freezing. Indoors counts if they sell it.",
  },
  {
    title: "A Photo From a Wedding",
    emoji: "💍",
    hint: "Dig through that camera roll.",
    rubric:
      "This one comes from people's camera rolls, so it does NOT need to be taken at the party. Reward clear wedding clues (dress, cake, bouquet, first dance, reception tables), throwback value (older photos and big hair score extra) and chaos (dance-floor disasters). Put your best guess of the year in `guess`, e.g. \"circa 1998\".",
  },
  {
    title: "Best Candid",
    emoji: "🕵️",
    hint: "They have no idea.",
    rubric:
      "Someone who doesn't know they're being photographed. Natural, unposed, funny timing. Obviously posed shots lose points.",
  },
];
