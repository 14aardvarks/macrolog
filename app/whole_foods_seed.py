"""Whole Foods starter data (v111): common whole foods with no barcode (apple, sweet potato, olive oil, ...), one
clean entry per real-world item, boiled down from Open Food Facts/USDA label sprawl rather than copied from it.
Figures are per 100 g (100 ml for a liquid), raw or as commonly prepared as noted in the name. Approximate, meant
to be edited over time.

Each entry: (name, unit, kcal, carbs_g, protein_g, fat_g, fiber_g). unit is "g" or "ml"; all other figures are
per 100 of that unit. A duplicate across categories in the review doc (soy milk, mayonnaise) appears here only
once to avoid two near-identical Whole Foods rows.

Not wired into app startup or into core.init/pantry.init on purpose, so it never runs during the test suite and
never slows or pollutes a test's foods table. Run once, by hand, after deploying this version (needs the
foods.household_id column, which pantry.init adds on the app's first boot after upgrade, so start the app at
least once first):

    docker exec -it macrolog python -m app.whole_foods_seed

Safe to run again later (after editing this file to add more items, say): seed_once only inserts rows for names
not already present under source='whole', so it never duplicates or overwrites what's already there.
"""
from __future__ import annotations

import re
import sqlite3

WHOLE_FOODS: list[tuple[str, str, float, float, float, float, float]] = [
    # Produce, Fruits
    ("Apple", "g", 52, 14, 0.3, 0.2, 2.4),
    ("Banana", "g", 89, 23, 1.1, 0.3, 2.6),
    ("Orange", "g", 47, 12, 0.9, 0.1, 2.4),
    ("Strawberry", "g", 32, 7.7, 0.7, 0.3, 2.0),
    ("Blueberry", "g", 57, 14, 0.7, 0.3, 2.4),
    ("Grapes", "g", 69, 18, 0.7, 0.2, 0.9),
    ("Avocado", "g", 160, 8.5, 2.0, 15, 6.7),
    ("Lemon", "g", 29, 9.3, 1.1, 0.3, 2.8),
    ("Lime", "g", 30, 11, 0.7, 0.2, 2.8),
    ("Mango", "g", 60, 15, 0.8, 0.4, 1.6),
    ("Pineapple", "g", 50, 13, 0.5, 0.1, 1.4),
    ("Watermelon", "g", 30, 7.6, 0.6, 0.2, 0.4),
    ("Cantaloupe", "g", 34, 8.2, 0.8, 0.2, 0.9),
    ("Honeydew melon", "g", 36, 9.1, 0.5, 0.1, 0.8),
    ("Peach", "g", 39, 10, 0.9, 0.3, 1.5),
    ("Plum", "g", 46, 11, 0.7, 0.3, 1.4),
    ("Pear", "g", 57, 15, 0.4, 0.1, 3.1),
    ("Cherries", "g", 63, 16, 1.1, 0.2, 2.1),
    ("Raspberries", "g", 52, 12, 1.2, 0.7, 6.5),
    ("Blackberries", "g", 43, 10, 1.4, 0.5, 5.3),
    ("Kiwi", "g", 61, 15, 1.1, 0.5, 3.0),
    ("Pomegranate", "g", 83, 19, 1.7, 1.2, 4.0),
    ("Grapefruit", "g", 42, 11, 0.8, 0.1, 1.6),
    ("Tangerine, mandarin", "g", 53, 13, 0.8, 0.3, 1.8),
    ("Apricot", "g", 48, 11, 1.4, 0.4, 2.0),
    ("Papaya", "g", 43, 11, 0.5, 0.3, 1.7),
    ("Fig, raw", "g", 74, 19, 0.8, 0.3, 2.9),
    ("Date, dried", "g", 282, 75, 2.5, 0.4, 8.0),
    ("Raisins", "g", 299, 79, 3.1, 0.5, 3.7),
    ("Dried apricot", "g", 241, 63, 3.4, 0.5, 7.3),
    ("Cranberries, raw", "g", 46, 12, 0.4, 0.1, 3.6),
    ("Coconut, meat", "g", 354, 15, 3.3, 33, 9.0),
    ("Guava", "g", 68, 14, 2.6, 1.0, 5.4),
    ("Passion fruit", "g", 97, 23, 2.2, 0.4, 10.4),
    ("Persimmon", "g", 70, 19, 0.6, 0.2, 3.6),
    # Produce, Vegetables
    ("Potato, raw", "g", 77, 17, 2.0, 0.1, 2.2),
    ("Sweet potato, raw", "g", 86, 20, 1.6, 0.1, 3.0),
    ("Broccoli", "g", 34, 7.0, 2.8, 0.4, 2.6),
    ("Spinach", "g", 23, 3.6, 2.9, 0.4, 2.2),
    ("Carrot", "g", 41, 10, 0.9, 0.2, 2.8),
    ("Tomato", "g", 18, 3.9, 0.9, 0.2, 1.2),
    ("Onion", "g", 40, 9.3, 1.1, 0.1, 1.7),
    ("Garlic", "g", 149, 33, 6.4, 0.5, 2.1),
    ("Bell pepper", "g", 31, 6.0, 1.0, 0.3, 2.1),
    ("Cucumber", "g", 15, 3.6, 0.7, 0.1, 0.5),
    ("Zucchini", "g", 17, 3.1, 1.2, 0.3, 1.0),
    ("Cauliflower", "g", 25, 5.0, 1.9, 0.3, 2.0),
    ("Cabbage", "g", 25, 5.8, 1.3, 0.1, 2.5),
    ("Brussels sprouts", "g", 43, 9.0, 3.4, 0.3, 3.8),
    ("Kale", "g", 49, 9.0, 4.3, 0.9, 3.6),
    ("Lettuce, romaine", "g", 17, 3.3, 1.2, 0.3, 2.1),
    ("Celery", "g", 16, 3.0, 0.7, 0.2, 1.6),
    ("Asparagus", "g", 20, 3.9, 2.2, 0.1, 2.1),
    ("Green beans", "g", 31, 7.0, 1.8, 0.2, 3.4),
    ("Peas, green", "g", 81, 14, 5.4, 0.4, 5.7),
    ("Corn, sweet", "g", 86, 19, 3.3, 1.4, 2.0),
    ("Mushroom, white", "g", 22, 3.3, 3.1, 0.3, 1.0),
    ("Beet", "g", 43, 10, 1.6, 0.2, 2.8),
    ("Radish", "g", 16, 3.4, 0.7, 0.1, 1.6),
    ("Eggplant", "g", 25, 6.0, 1.0, 0.2, 3.0),
    ("Butternut squash", "g", 45, 12, 1.0, 0.1, 2.0),
    ("Acorn squash", "g", 40, 10, 0.8, 0.1, 1.5),
    ("Pumpkin", "g", 26, 6.5, 1.0, 0.1, 0.5),
    ("Leek", "g", 61, 14, 1.5, 0.3, 1.8),
    ("Scallion, green onion", "g", 32, 7.3, 1.8, 0.2, 2.6),
    ("Bok choy", "g", 13, 2.2, 1.5, 0.2, 1.0),
    ("Turnip", "g", 28, 6.4, 0.9, 0.1, 1.8),
    ("Parsnip", "g", 75, 18, 1.2, 0.3, 4.9),
    ("Artichoke", "g", 47, 11, 3.3, 0.2, 5.4),
    ("Okra", "g", 33, 7.5, 1.9, 0.2, 3.2),
    ("Fennel bulb", "g", 31, 7.3, 1.2, 0.2, 3.1),
    ("Swiss chard", "g", 19, 3.7, 1.8, 0.2, 1.6),
    ("Collard greens", "g", 32, 5.4, 3.0, 0.6, 4.0),
    ("Snap peas", "g", 42, 7.6, 2.8, 0.2, 2.6),
    ("Jalapeno pepper", "g", 29, 6.5, 0.9, 0.4, 2.8),
    # Grains
    ("White rice, cooked", "g", 130, 28, 2.7, 0.3, 0.4),
    ("Brown rice, cooked", "g", 123, 26, 2.7, 1.0, 1.6),
    ("Rolled oats, dry", "g", 389, 66, 17, 7.0, 11),
    ("Quinoa, cooked", "g", 120, 21, 4.4, 1.9, 2.8),
    ("Whole wheat bread", "g", 247, 41, 13, 3.4, 7.0),
    ("White bread", "g", 265, 49, 9.0, 3.2, 2.7),
    ("Pasta, cooked", "g", 131, 25, 5.0, 1.1, 1.8),
    ("Couscous, cooked", "g", 112, 23, 3.8, 0.2, 1.4),
    ("Barley, cooked", "g", 123, 28, 2.3, 0.4, 3.8),
    ("Buckwheat, cooked", "g", 92, 20, 3.4, 0.6, 2.7),
    ("Farro, cooked", "g", 127, 26, 5.0, 1.0, 3.5),
    ("Bulgur, cooked", "g", 83, 19, 3.1, 0.2, 4.5),
    ("Millet, cooked", "g", 119, 23, 3.5, 1.0, 1.3),
    ("Cornmeal, dry", "g", 370, 79, 7.3, 3.9, 7.3),
    ("Tortilla, corn", "g", 218, 44, 5.7, 2.9, 6.3),
    ("Tortilla, flour", "g", 310, 51, 8.2, 7.5, 2.6),
    ("Rye bread", "g", 259, 48, 9.0, 3.3, 5.8),
    ("Rice cakes", "g", 387, 81, 8.2, 2.8, 4.0),
    ("Polenta, cooked", "g", 70, 15, 1.6, 0.4, 1.4),
    ("Wild rice, cooked", "g", 101, 21, 4.0, 0.3, 1.8),
    ("Granola", "g", 471, 64, 10, 20, 7.0),
    ("Cream of wheat, cooked", "g", 60, 13, 1.8, 0.3, 0.6),
    ("Bagel", "g", 250, 49, 10, 1.5, 2.1),
    ("English muffin", "g", 227, 44, 8.0, 1.8, 2.5),
    # Legumes and Meat Alternatives
    ("Lentils, cooked", "g", 116, 20, 9.0, 0.4, 7.9),
    ("Chickpeas, cooked", "g", 164, 27, 8.9, 2.6, 7.6),
    ("Black beans, cooked", "g", 132, 24, 8.9, 0.5, 8.7),
    ("Tofu, firm", "g", 144, 2.8, 15.5, 8.7, 2.3),
    ("Tempeh", "g", 193, 9.4, 20.3, 11, 1.4),
    ("Seitan, cooked", "g", 130, 4.0, 25, 2.0, 0.6),
    ("Edamame, cooked", "g", 121, 10, 11, 5.0, 5.0),
    ("Peanut butter", "g", 588, 20, 25, 50, 6.0),
    ("Kidney beans, cooked", "g", 127, 23, 8.7, 0.5, 6.4),
    ("Pinto beans, cooked", "g", 143, 26, 9.0, 0.7, 9.0),
    ("Navy beans, cooked", "g", 140, 26, 8.2, 0.6, 10.5),
    ("Split peas, cooked", "g", 118, 21, 8.3, 0.4, 8.3),
    ("Lima beans, cooked", "g", 115, 21, 7.8, 0.4, 7.0),
    ("Fava beans, cooked", "g", 110, 20, 7.6, 0.4, 5.4),
    ("Black-eyed peas, cooked", "g", 116, 21, 8.0, 0.5, 6.5),
    ("Soybeans, cooked", "g", 173, 10, 16.6, 9.0, 6.0),
    ("Hummus", "g", 166, 14, 7.9, 9.6, 6.0),
    ("Veggie burger patty", "g", 155, 11, 15, 6.0, 5.0),
    ("TVP, dry (textured vegetable protein)", "g", 327, 29, 52, 1.2, 13),
    # Nuts and Seeds
    ("Almonds", "g", 579, 22, 21, 50, 12.5),
    ("Walnuts", "g", 654, 14, 15, 65, 6.7),
    ("Peanuts", "g", 567, 16, 26, 49, 8.5),
    ("Chia seeds", "g", 486, 42, 17, 31, 34),
    ("Flaxseed", "g", 534, 29, 18, 42, 27),
    ("Pumpkin seeds", "g", 559, 11, 30, 49, 6.0),
    ("Sunflower seeds", "g", 584, 20, 21, 51, 8.6),
    ("Cashews", "g", 553, 30, 18, 44, 3.3),
    ("Pistachios", "g", 560, 28, 20, 45, 10),
    ("Pecans", "g", 691, 14, 9.2, 72, 9.6),
    ("Brazil nuts", "g", 659, 12, 14, 66, 7.5),
    ("Macadamia nuts", "g", 718, 14, 7.9, 76, 8.6),
    ("Hazelnuts", "g", 628, 17, 15, 61, 9.7),
    ("Sesame seeds", "g", 573, 23, 18, 50, 12),
    ("Hemp seeds", "g", 553, 9.0, 32, 49, 4.0),
    ("Almond butter", "g", 614, 19, 21, 56, 10),
    ("Tahini", "g", 595, 21, 17, 54, 9.3),
    ("Pine nuts", "g", 673, 13, 14, 68, 3.7),
    # Dairy and Alternatives
    ("Vitamin D whole milk", "ml", 61, 4.8, 3.2, 3.3, 0),
    ("Skim milk", "ml", 34, 5.0, 3.4, 0.1, 0),
    ("2% milk", "ml", 50, 4.9, 3.4, 2.0, 0),
    ("Oat milk, unsweetened", "ml", 47, 7.0, 1.0, 1.5, 0.8),
    ("Almond milk, unsweetened", "ml", 13, 0.3, 0.4, 1.1, 0.2),
    ("Soy milk, unsweetened", "ml", 33, 1.8, 3.3, 1.8, 0.6),
    ("Coconut milk, canned", "ml", 230, 6.0, 2.3, 24, 2.2),
    ("Greek yogurt, plain nonfat", "g", 59, 3.6, 10, 0.4, 0),
    ("Greek yogurt, plain whole milk", "g", 97, 4.0, 9.0, 5.0, 0),
    ("Regular yogurt, plain", "g", 61, 4.7, 3.5, 3.3, 0),
    ("Cheddar cheese", "g", 403, 1.3, 25, 33, 0),
    ("Mozzarella cheese", "g", 280, 2.2, 22, 17, 0),
    ("Parmesan cheese", "g", 431, 4.1, 38, 29, 0),
    ("Cottage cheese, low fat", "g", 72, 3.4, 12, 1.0, 0),
    ("Cream cheese", "g", 342, 5.5, 6.0, 34, 0),
    ("Feta cheese", "g", 264, 4.1, 14, 21, 0),
    ("Sour cream", "g", 193, 4.6, 2.4, 19, 0),
    ("Heavy cream", "ml", 340, 2.8, 2.1, 36, 0),
    ("Half and half", "ml", 131, 4.3, 3.0, 11.5, 0),
    ("Buttermilk", "ml", 40, 4.8, 3.3, 1.0, 0),
    # Eggs
    ("Egg, whole, raw", "g", 143, 0.7, 12.6, 9.5, 0),
    ("Egg white, raw", "g", 52, 0.7, 11, 0.2, 0),
    ("Egg yolk, raw", "g", 322, 3.6, 16, 27, 0),
    ("Egg, hard boiled", "g", 155, 1.1, 13, 11, 0),
    ("Egg, fried", "g", 196, 0.8, 14, 15, 0),
    ("Duck egg", "g", 185, 1.5, 13, 14, 0),
    # Meat and Poultry
    ("Chicken breast, cooked, skinless", "g", 165, 0, 31, 3.6, 0),
    ("Chicken thigh, cooked, skinless", "g", 209, 0, 26, 11, 0),
    ("Ground beef 85/15, cooked", "g", 250, 0, 26, 17, 0),
    ("Ground beef 93/7, cooked", "g", 164, 0, 26, 6.0, 0),
    ("Turkey breast, cooked", "g", 135, 0, 30, 1.0, 0),
    ("Ground turkey, cooked", "g", 189, 0, 27, 8.3, 0),
    ("Bacon, cooked", "g", 541, 1.4, 37, 42, 0),
    ("Pork chop, cooked", "g", 231, 0, 26, 13, 0),
    ("Pork tenderloin, cooked", "g", 143, 0, 26, 3.5, 0),
    ("Ham, cooked", "g", 145, 1.5, 21, 5.5, 0),
    ("Beef sirloin steak, cooked", "g", 183, 0, 29, 7.0, 0),
    ("Beef ribeye, cooked", "g", 291, 0, 24, 22, 0),
    ("Ground pork, cooked", "g", 297, 0, 25, 21, 0),
    ("Lamb, cooked", "g", 294, 0, 25, 21, 0),
    ("Chicken wings, cooked", "g", 203, 0, 30, 8.1, 0),
    ("Chicken drumstick, cooked", "g", 172, 0, 28, 5.7, 0),
    ("Deli turkey slices", "g", 104, 3.0, 17, 1.7, 0),
    ("Deli ham slices", "g", 110, 3.0, 17, 3.5, 0),
    ("Sausage, pork, cooked", "g", 325, 2.0, 14, 29, 0),
    ("Beef jerky", "g", 410, 11, 33, 7.0, 1.6),
    ("Veal, cooked", "g", 196, 0, 31, 7.0, 0),
    ("Venison, cooked", "g", 158, 0, 30, 3.2, 0),
    ("Duck breast, cooked", "g", 201, 0, 24, 11, 0),
    ("Corned beef, cooked", "g", 251, 0, 19, 19, 0),
    # Fish and Seafood
    ("Salmon, cooked", "g", 206, 0, 22, 13, 0),
    ("Tuna, canned in water", "g", 116, 0, 26, 1.0, 0),
    ("Shrimp, cooked", "g", 99, 0.2, 24, 0.3, 0),
    ("Tilapia, cooked", "g", 128, 0, 26, 2.7, 0),
    ("Cod, cooked", "g", 105, 0, 23, 0.9, 0),
    ("Halibut, cooked", "g", 111, 0, 23, 1.6, 0),
    ("Trout, cooked", "g", 190, 0, 26, 8.5, 0),
    ("Sardines, canned in oil", "g", 208, 0, 25, 11, 0),
    ("Mackerel, cooked", "g", 262, 0, 24, 18, 0),
    ("Crab, cooked", "g", 97, 0, 19, 1.5, 0),
    ("Lobster, cooked", "g", 89, 0, 19, 0.9, 0),
    ("Scallops, cooked", "g", 111, 5.0, 21, 0.8, 0),
    ("Clams, cooked", "g", 148, 5.1, 26, 1.9, 0),
    ("Mussels, cooked", "g", 172, 7.4, 24, 4.5, 0),
    ("Oysters, cooked", "g", 79, 4.7, 9.0, 2.9, 0),
    ("Catfish, cooked", "g", 105, 0, 18, 2.9, 0),
    ("Swordfish, cooked", "g", 144, 0, 23, 4.8, 0),
    ("Anchovies, canned", "g", 210, 0, 29, 10, 0),
    ("Tuna, canned in oil", "g", 198, 0, 24, 8.2, 0),
    ("Squid, calamari, cooked", "g", 92, 3.1, 16, 1.4, 0),
    ("Pollock, cooked", "g", 92, 0, 20, 0.9, 0),
    ("Sea bass, cooked", "g", 124, 0, 23, 2.6, 0),
    ("Octopus, cooked", "g", 164, 4.4, 30, 2.1, 0),
    ("Herring, cooked", "g", 203, 0, 23, 12, 0),
    ("Flounder, cooked", "g", 86, 0, 18, 1.1, 0),
    # Oils and Fats
    ("Olive oil", "g", 884, 0, 0, 100, 0),
    ("Butter", "g", 717, 0.1, 0.9, 81, 0),
    ("Coconut oil", "g", 862, 0, 0, 99, 0),
    ("Canola oil", "g", 884, 0, 0, 100, 0),
    ("Vegetable oil", "g", 884, 0, 0, 100, 0),
    ("Avocado oil", "g", 884, 0, 0, 100, 0),
    ("Sesame oil", "g", 884, 0, 0, 100, 0),
    ("Ghee", "g", 876, 0, 0.3, 100, 0),
    ("Margarine", "g", 717, 0.9, 0.2, 80, 0),
    ("Lard", "g", 902, 0, 0, 100, 0),
    ("Peanut oil", "g", 884, 0, 0, 100, 0),
    ("Flaxseed oil", "g", 884, 0, 0, 100, 0),
    ("Shortening", "g", 884, 0, 0, 100, 0),
    # Condiments and Pantry Staples
    ("Soy sauce", "ml", 53, 4.9, 8.0, 0.6, 0.8),
    ("Ketchup", "g", 112, 27, 1.3, 0.1, 0.3),
    ("Mustard", "g", 66, 5.3, 4.4, 4.0, 3.3),
    ("Honey", "g", 304, 82, 0.3, 0, 0.2),
    ("Maple syrup", "g", 260, 67, 0, 0.1, 0),
    ("Mayonnaise", "g", 680, 0.6, 1.0, 75, 0),
    ("BBQ sauce", "g", 172, 40, 1.0, 0.6, 0.9),
    ("Hot sauce", "g", 12, 1.8, 0.6, 0.4, 0.3),
    ("Salsa", "g", 29, 6.0, 1.4, 0.2, 1.6),
    ("Balsamic vinegar", "ml", 88, 17, 0.5, 0, 0),
    ("Apple cider vinegar", "ml", 22, 0.9, 0, 0, 0),
    ("Worcestershire sauce", "ml", 78, 20, 0, 0, 0),
    ("Ranch dressing", "g", 324, 9.0, 1.3, 33, 0.5),
    ("Italian dressing", "g", 262, 9.0, 0.3, 25, 0.1),
    ("Pesto", "g", 303, 5.0, 4.0, 30, 1.5),
    ("Tomato paste", "g", 82, 19, 4.3, 0.5, 4.1),
    ("Black pepper", "g", 251, 64, 10, 3.3, 25),
    ("Sugar, white granulated", "g", 387, 100, 0, 0, 0),
    ("Brown sugar", "g", 380, 98, 0, 0, 0),
    ("Vanilla extract", "ml", 288, 13, 0.1, 0.1, 0),
    ("Baking powder", "g", 53, 28, 0, 0, 0.2),
    ("Cornstarch", "g", 381, 91, 0.3, 0.1, 0.9),
    ("Flour, all-purpose", "g", 364, 76, 10, 1.0, 2.7),
    ("Coconut flakes, sweetened", "g", 476, 46, 3.3, 33, 4.0),
    ("Chocolate chips, semi-sweet", "g", 479, 64, 4.2, 27, 7.0),
    ("Cocoa powder, unsweetened", "g", 228, 58, 20, 14, 37),
    ("Jam, preserves", "g", 250, 62, 0.4, 0.1, 1.0),
    ("Pickle, dill", "g", 11, 2.3, 0.3, 0.2, 1.2),
]


def slug(name: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", name.lower())).strip("-")


def seed_once(c: sqlite3.Connection) -> int:
    """Insert WHOLE_FOODS as source 'whole', household_id null (shared by everyone, owned by nobody). source_id is
    a slug of the name, stable across runs, so core.save_food's own ON CONFLICT(source, source_id) DO NOTHING makes
    this safe to call more than once: a name already seeded is skipped, a new one added to WHOLE_FOODS later is
    picked up. Needs foods.household_id to already exist (added by pantry.init on the app's first v109+ boot).
    Returns how many rows were newly inserted."""
    from . import core  # local import: avoids a cycle (core does not import this module)
    for name, unit, kcal, carbs, protein, fat, fiber in WHOLE_FOODS:
        food = core.normalize_food({
            "source": "whole", "source_id": slug(name), "name": name,
            "serving_amount": 100, "serving_unit": unit,
            "serving_g": 100 if unit == "g" else None, "serving_ml": 100 if unit == "ml" else None,
            "label_text": f"100 {unit}", "kcal": kcal, "carbs": carbs, "protein": protein, "fat": fat, "fiber": fiber,
        }, ("whole",))
        core.save_food(c, food)  # ON CONFLICT(source, source_id) DO NOTHING: already-seeded names are a no-op
    return c.execute("SELECT COUNT(*) FROM foods WHERE source='whole'").fetchone()[0]


def main() -> int:
    from . import db

    with db.conn() as c:
        if "household_id" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:
            print("foods.household_id does not exist yet - start the app at least once after deploying this "
                  "version first (it adds the column on boot), then run this again.")
            return 1
        before = c.execute("SELECT COUNT(*) FROM foods WHERE source='whole'").fetchone()[0]
        total = seed_once(c)
    print(f"Whole Foods: {total} rows now (was {before}, {len(WHOLE_FOODS)} in the seed list).")
    return 0


if __name__ == "__main__":
    import sys

    sys.exit(main())
