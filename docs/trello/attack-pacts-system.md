# Attack & Pacts System

Exported from the Trello board. [Back to the index](README.md).

## Active attacks

[Trello card](https://trello.com/c/iAYsw2YP)

Foundation for it, how to implement active attack, preparation cost, preparation time maybe cool down.

Alert system for the enemy and popup of the result.

Upgrades to upgrade the attack, more potent, faster, cheaper, more effects.

### Checklist

- [x] Steal percent of resources
- [x] Decrease for some time the production or other param
- [x] Disable highlight or clicking
- [x] Disable the option to buy upgrades/generators
- [ ] Revert the opponent's resources to what they were 10 seconds before the attack

## Conditional Pacts

[Trello card](https://trello.com/c/JAVgTeix)

**Status (2026-12-19):** Not done.

Like active pacts but with condition like If the enemy in 10 seconds spent 10,000 wood, get boost

## For the clicking pact add visual affect of clicking

[Trello card](https://trello.com/c/n8xKW4dW)

**Status (2026-12-19):** Not done. Drum Accord's auto-clicks show only as a text line in the relations panel.

## Pacts missing prepare time

[Trello card](https://trello.com/c/H7gSSFAB)

**Status (2026-12-19):** Not done. Pacts open on the activating tick by design (#167).

## Show prepare time and cooldown on attacks card

[Trello card](https://trello.com/c/L2rAJHTP)

**Status (2026-12-19):** Partly done. The card shows live countdowns while preparing, active and cooling down, but static values only when an upgrade has changed them. The Data panel shows all of them (#183).

Lets show the prepare time/ cooldown and duration in the attack card

## Make the ui for attacks better

[Trello card](https://trello.com/c/vjmqy0H3)

Make the description bigger in the editor or elastic make the costs smaller

## Attack Slots

[Trello card](https://trello.com/c/TthdjQQN)

**Status (2026-12-19):** Not done. Slots (#139) only cap how many attacks of each kind you hold, and #169 gives each attack a slot cost. Targets are still fixed in the tree.

כרגע התקפה יכולה לטרגט גנרטור ספציפי או אפגרייד אחד ספציפי. יש הרבה אפגריידים במשחק ויהיו יותר עם הזמן, ואנחנו לא נרצה להצטרך להגדיל את העץ של ההתקפות ידנית בכל פעם שזה קורה.

אני לא מציע לגנרט את עץ ההתקפות באופן אוטומטי (למרות שזו בהחלט אפשרות).

אתה הצעת את המולטי-סלקט שעוזר קצת לבעיה הזו, אבל יש לי רעיון שלדעתי אפילו יותר חזק:

לתת למשתמש להחליט מה הוא רוצה לתקוף. בדיוק. תן לזה להתעכל. יהיו נגיד שניים או שלושה slotים של התקפות שהמשתמש מחליט מה לשים בהן כשהוא פותח אותן, ואולי הוא אפילו יכול לשפר את ה-slot עצמו באמצעות אפגריידים, ואז זה יוצר שני קטעים יפים:

1. זה מעודד משתמשים להתמקד באסטרטגיה ספציפית (מה שגם מעודד את היריב לנסות להבין את האסטרטגיה של היריב כי זה יתגמל אותו בהתאם).
2. יהיה אפשר לשנות אסטרטגיה באמצע המשחק (כלומר להחליף את ההתקפה שב-slot)... אבל זה עולה משאבים. אז אנחנו לא מכריחים את השחקנים לאסטרטגיה אחת כל המשחק, אבל אנחנו כן מעודדים אותם לא להחליף אסטרטגיה כל שנייה.

## More attacks ideas

[Trello card](https://trello.com/c/ZQFVY7XM)

**Status (2026-12-19):** None of these exist yet.

### Passive Attacks

- [ ] Passive attack: Decrease the generator refund

### Active Attacks

- [ ] Active attack: An simple and cheap attack to change the highlight of the enemy
- [ ] Active attack: Throw a captcha at the enemy

## More pacts ideas

[Trello card](https://trello.com/c/L65M5lON)

**Status (2026-12-19):** Not done.

### Active Pacts

- [ ] Active pacts - make one tick have the production of 100 for both players

### Passive Pacts

## Archived

### Attacks system

[Trello card](https://trello.com/c/GeeyrJBG)

Attack panel with data about passive attack and active attack

For now just some passive and active attack

Later maybe to do a pool of 3 out of 8 passive attack to activate And 2 out of 5 active attack to purchase Active attack has preparation time and cost and maybe cooldown

### Foundation

[Trello card](https://trello.com/c/7junM0oT)
