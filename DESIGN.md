# Design System

**Brand:** Casper  
**Design Direction:** Minimal · Professional · Calm · Modern  
**Primary Brand Color:** `#a5bdcf`

---

## 1. Design Philosophy

The visual identity should communicate simplicity, trust, clarity, and professionalism.

### Core principles

- **Minimalism:** Avoid unnecessary decoration, gradients, and visual noise.
- **Consistency:** Use predefined colors, spacing, typography, and component styles.
- **Clarity:** Every element should have a clear purpose.
- **Subtle hierarchy:** Use contrast, spacing, and typography instead of excessive colors.
- **Accessibility:** Maintain readable contrast, especially for text, buttons, and interactive elements.

The interface should feel light, spacious, structured, and easy to navigate.

---

## 2. Color System

The primary brand color is Casper Blue (`#a5bdcf`).

### Brand palette

| Token      | Hex       | Intended usage                         |
| ---------- | --------- | -------------------------------------- |
| Casper 50  | `#f4f7fa` | Main application background            |
| Casper 100 | `#e7edf2` | Secondary backgrounds                  |
| Casper 200 | `#d4e0e9` | Borders, separators, subtle highlights |
| Casper 300 | `#b7cbd9` | Hover backgrounds, selected states     |
| Casper 400 | `#a5bdcf` | Primary brand identity                 |
| Casper 500 | `#7a99b7` | Secondary brand elements               |
| Casper 600 | `#6884a8` | Primary buttons and active controls    |
| Casper 700 | `#5c7499` | Button hover states and emphasis       |
| Casper 800 | `#4f607e` | Strong text and icons                  |
| Casper 900 | `#425066` | Headings and high-emphasis text        |
| Casper 950 | `#2c333f` | Main text and dark UI elements         |

### Color application

| UI Element                   | Color      |
| ---------------------------- | ---------- |
| Main application background  | Casper 50  |
| Cards and surfaces           | `#ffffff`  |
| Sidebar background           | `#ffffff`  |
| Primary brand accents        | Casper 400 |
| Primary buttons              | Casper 600 |
| Primary button hover         | Casper 700 |
| Secondary button background  | Casper 100 |
| Secondary button hover       | Casper 200 |
| Active navigation background | Casper 100 |
| Active navigation indicator  | Casper 600 |
| Borders and dividers         | Casper 200 |
| Primary text                 | Casper 950 |
| Secondary text               | Casper 800 |
| Muted text                   | Casper 700 |
| Disabled backgrounds         | Casper 100 |
| Disabled text                | Casper 500 |

### Important color rules

- Never use Casper 400 as a white-text button background.
- Use Casper 600 or darker for important interactive elements.
- Use Casper 50 and white for most backgrounds.
- Avoid using multiple shades of blue in the same component.
- Use the darker shades for contrast, not decoration.
- Do not use Casper 950 for every background. Reserve it for intentional dark surfaces.

---

## 3. Semantic Colors

Brand colors should not replace standard feedback colors.

Use semantic colors for communicating system states.

| Purpose     | Color     | Usage                                    |
| ----------- | --------- | ---------------------------------------- |
| Success     | `#15803d` | Completed actions, successful operations |
| Warning     | `#b45309` | Pending actions, warnings                |
| Error       | `#dc2626` | Errors, destructive actions              |
| Information | `#2563eb` | Informational messages                   |
| Neutral     | `#64748b` | General status and secondary information |

Use semantic colors sparingly. Avoid turning entire cards or sections into strongly colored backgrounds.

For subtle status backgrounds, use a very light tint of the corresponding semantic color.

---

## 4. Typography

Use a modern sans-serif font with excellent readability.

**Recommended font:** Inter

### Typography scale

| Element         |    Size | Weight  |
| --------------- | ------: | ------- |
| Page title      | 28–32px | 600–700 |
| Section heading | 20–24px | 600     |
| Card heading    | 16–18px | 600     |
| Body text       | 14–16px | 400     |
| Secondary text  | 13–14px | 400     |
| Labels          | 12–13px | 500     |
| Buttons         |    14px | 500–600 |
| Small metadata  |    12px | 400     |

### Typography rules

- Use Casper 950 for primary headings and body text.
- Use Casper 800 for secondary text.
- Use Casper 700 for less prominent supporting information.
- Avoid unnecessary bold text.
- Maintain consistent line heights.
- Use sentence case instead of excessive uppercase text.
- Avoid using more than three font weights on a single screen.

---

## 5. Layout & Spacing

Use a consistent 4px-based spacing system.

| Token | Value | Usage                      |
| ----- | ----: | -------------------------- |
| 1     |   4px | Small icon spacing         |
| 2     |   8px | Compact spacing            |
| 3     |  12px | Input and label spacing    |
| 4     |  16px | Standard component spacing |
| 5     |  20px | Card internal spacing      |
| 6     |  24px | Section spacing            |
| 8     |  32px | Large section spacing      |
| 10    |  40px | Page-level separation      |
| 12    |  48px | Major layout spacing       |

### Layout principles

- Use generous whitespace.
- Keep content aligned to a consistent grid.
- Avoid overcrowding cards.
- Maintain consistent horizontal padding.
- Use clear separation between page sections.
- Prefer structured layouts over unnecessary containers.

---

## 6. Border Radius & Shadows

### Border radius

| Component        | Radius |
| ---------------- | -----: |
| Small badges     |    6px |
| Inputs           |    8px |
| Buttons          |    8px |
| Cards            |   12px |
| Modals           |   16px |
| Large containers |   16px |

Avoid excessive pill-shaped elements unless they represent badges or compact status indicators.

### Shadows

Use subtle shadows only when an element needs visual elevation.

| Element   | Shadow             |
| --------- | ------------------ |
| Cards     | Very subtle        |
| Dropdowns | Soft medium shadow |
| Modals    | Medium shadow      |
| Buttons   | No default shadow  |
| Inputs    | No default shadow  |

Prefer borders over shadows for separating standard content.

---

## 7. Component Guidelines

### Buttons

**Primary button**

- Background: Casper 600
- Text: White
- Hover: Casper 700
- Radius: 8px
- Font weight: 600

**Secondary button**

- Background: Casper 100
- Text: Casper 950
- Border: Casper 200
- Hover: Casper 200

**Ghost button**

- Background: Transparent
- Text: Casper 800
- Hover: Casper 100

**Destructive button**

- Background: Red
- Text: White

Avoid multiple primary buttons competing for attention in the same section.

### Cards

- Background: White
- Border: Casper 200
- Radius: 12px
- Padding: 20–24px
- Shadow: Minimal or none

Cards should organize related information, not wrap every individual element.

### Inputs

- Background: White
- Text: Casper 950
- Border: Casper 200
- Placeholder: Casper 500
- Focus border: Casper 600
- Focus ring: Subtle Casper 300
- Radius: 8px

### Navigation

- Default text: Casper 800
- Active text: Casper 950
- Active background: Casper 100
- Active indicator: Casper 600
- Hover background: Casper 50

Navigation should remain visually quiet and easy to scan.

### Badges & Status

Use light backgrounds with darker text.

Examples:

- Neutral: Casper 100 background, Casper 800 text.
- Brand: Casper 100 background, Casper 900 text.
- Success: Light green background, dark green text.
- Warning: Light amber background, dark amber text.
- Error: Light red background, dark red text.

---

## 8. Icons

Use Lucide icons consistently.

Guidelines:

- Default icon size: 18–20px.
- Small icons: 14–16px.
- Large feature icons: 24px.
- Default color: Casper 800.
- Active icon color: Casper 600.
- Maintain consistent stroke width.
- Avoid mixing filled and outlined icon styles unnecessarily.

Icons should support understanding, not serve as decoration.

---

## 9. Dark Mode

Dark mode should use the darker Casper shades as its foundation.

| Element              | Color      |
| -------------------- | ---------- |
| Main background      | Casper 950 |
| Secondary background | Casper 900 |
| Cards                | Casper 900 |
| Borders              | Casper 800 |
| Primary text         | Casper 50  |
| Secondary text       | Casper 200 |
| Brand accent         | Casper 300 |
| Primary button       | Casper 400 |
| Primary button text  | Casper 950 |

Maintain the same visual hierarchy as light mode.

---

## 10. Design Do's & Don'ts

### Do

- Use white space generously.
- Keep backgrounds neutral.
- Use Casper 400 as a recognizable brand accent.
- Use Casper 600–950 for strong contrast.
- Maintain consistent spacing and component sizes.
- Prefer subtle borders over heavy shadows.
- Keep the interface clean and predictable.

### Don't

- Don't use gradients everywhere.
- Don't use the primary brand color as every background.
- Don't use light blue text on white backgrounds.
- Don't use too many accent colors.
- Don't add shadows to every card.
- Don't overuse rounded containers.
- Don't make every element visually prominent.
- Don't use decorative elements that compete with actual content.

---

## 11. CSS Design Tokens

```css
:root {
  /* Brand palette */
  --color-casper-50: #f4f7fa;
  --color-casper-100: #e7edf2;
  --color-casper-200: #d4e0e9;
  --color-casper-300: #b7cbd9;
  --color-casper-400: #a5bdcf;
  --color-casper-500: #7a99b7;
  --color-casper-600: #6884a8;
  --color-casper-700: #5c7499;
  --color-casper-800: #4f607e;
  --color-casper-900: #425066;
  --color-casper-950: #2c333f;

  /* Semantic colors */
  --color-success: #15803d;
  --color-warning: #b45309;
  --color-error: #dc2626;
  --color-info: #2563eb;

  /* Surfaces */
  --background: #f4f7fa;
  --surface: #ffffff;
  --surface-secondary: #e7edf2;

  /* Text */
  --text-primary: #2c333f;
  --text-secondary: #4f607e;
  --text-muted: #5c7499;

  /* Borders */
  --border-default: #d4e0e9;
  --border-strong: #b7cbd9;

  /* Interactive */
  --button-primary: #6884a8;
  --button-primary-hover: #5c7499;
  --button-primary-text: #ffffff;

  /* Typography */
  --font-family: "Inter", sans-serif;

  /* Radius */
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;

  /* Spacing */
  --spacing-1: 4px;
  --spacing-2: 8px;
  --spacing-3: 12px;
  --spacing-4: 16px;
  --spacing-5: 20px;
  --spacing-6: 24px;
  --spacing-8: 32px;
}
```

---

## 12. Final Visual Direction

The overall UI should follow this distribution:

- **70% Neutral:** White and Casper 50 backgrounds.
- **20% Structure:** Casper 100–300 for borders, subtle surfaces, and separators.
- **10% Brand:** Casper 400–700 for accents, active elements, and interactions.

The final result should feel like a polished professional SaaS product: clean layouts, readable typography, restrained color usage, subtle interactions, and consistent visual hierarchy.

**Golden rule:** Let the content lead. Let the brand color support it. Never let decoration compete with usability.
