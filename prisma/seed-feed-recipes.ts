// Photos are illustrative. Each ID refers to a food photo at https://www.pexels.com/photo/<id>/.
export const photoUrl = (id: number, width = 1100) =>
  `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=${width}`;

type Recipe = {
  cuisine: string;
  tag: string;
  photo: number;
  minutes: number;
  servings: number;
  ingredients: string[];
  steps: [title: string, details: string][];
  variations: [title: string, ingredient: string, step: string][];
};

export const recipes: Recipe[] = [
  {
    cuisine: 'Indian', tag: 'Chickpeas', photo: 9287035, minutes: 30, servings: 4,
    ingredients: ['2 cans chickpeas, drained', '1 onion, diced', '3 garlic cloves, minced', '1 cup crushed tomatoes', '1 tsp ground cumin', '1 tsp garam masala', '1 tbsp oil', 'Salt to taste'],
    steps: [
      ['Start the masala', 'Soften the onion in oil over medium heat. Add garlic, cumin and garam masala for 30 seconds.'],
      ['Simmer the chickpeas', 'Stir in the tomatoes, chickpeas and half a cup of water. Simmer uncovered for 15 minutes, then season.'],
    ],
    variations: [
      ['Lemon Chana Masala', '1 lemon', 'Squeeze the lemon over the pot off the heat and stir just before serving.'],
      ['Spinach and Chickpea Masala', '2 cups baby spinach', 'Fold in the spinach and cook for another minute until the leaves wilt.'],
      ['Creamy Coconut Chana', '1/2 cup coconut milk', 'Stir in the coconut milk and simmer for 3 minutes before serving.'],
      ['Tamarind Chickpea Curry', '1 tsp tamarind concentrate', 'Stir in the tamarind a little at a time until the sauce is gently tangy.'],
      ['Cilantro and Green Chilli Chana', '1/4 cup chopped cilantro and 1 green chilli', 'Stir the cilantro and finely sliced chilli into the curry just before serving.'],
    ],
  },
  {
    cuisine: 'Bangladeshi', tag: 'Dal', photo: 29850843, minutes: 25, servings: 4,
    ingredients: ['1 cup red lentils', '3 cups water', '1/2 tsp turmeric', '2 tbsp oil', '3 garlic cloves, sliced', 'Salt to taste'],
    steps: [
      ['Cook the dal', 'Rinse the lentils. Bring them to a boil with the water and turmeric, then simmer until soft, about 15 minutes.'],
      ['Temper the garlic', 'Fry the sliced garlic in oil until lightly golden. Stir it into the dal and season.'],
    ],
    variations: [
      ['Lebu Masoor Dal', '1 lime', 'Squeeze lime into the dal off the heat and serve with steamed rice.'],
      ['Tomato Masoor Dal', '1 ripe tomato, finely diced', 'Stir in the tomato and simmer until it softens, about 5 minutes.'],
      ['Cumin and Chilli Dal', '1 tsp cumin seeds and 1 dried red chilli', 'Toast the cumin and chilli in a small spoonful of oil and pour over the bowls.'],
      ['Masoor Dal with Spinach', '2 cups chopped spinach', 'Simmer the spinach in the hot dal until tender, about 2 minutes.'],
      ['Coconut and Turmeric Dal', '1/2 cup coconut milk', 'Add the coconut milk and simmer gently until creamy.'],
    ],
  },
  {
    cuisine: 'Mughlai', tag: 'Biryani', photo: 12737656, minutes: 65, servings: 4,
    ingredients: ['2 cups basmati rice', '500 g boneless chicken thighs', '1/2 cup plain yogurt', '2 onions, thinly sliced', '1 tbsp ginger garlic paste', '2 tsp biryani masala', '3 tbsp oil', 'Salt to taste'],
    steps: [
      ['Prepare the rice and chicken', 'Soak the rinsed rice for 20 minutes and boil until just shy of tender, then drain. Toss the chicken with yogurt, ginger garlic paste, masala and salt.'],
      ['Cook and layer', 'Brown the onions in oil. Set aside a third, then add the chicken and cook through. Layer the rice and reserved onions on top, cover tightly and steam on low heat for 10 minutes. Rest for 5 minutes.'],
    ],
    variations: [
      ['Mint Chicken Biryani', '1/2 cup fresh mint', 'Scatter roughly torn mint over the finished rice and gently fold the layers together.'],
      ['Lemon and Crispy Onion Biryani', '1 lemon and 1/4 cup fried onions', 'Top with crisp onions and add a squeeze of lemon at the table.'],
      ['Cashew Chicken Biryani', '1/3 cup unsalted cashews', 'Toast the cashews until golden and scatter them over the rice.'],
      ['Saffron Chicken Biryani', '1 pinch saffron and 2 tbsp warm milk', 'Steep the saffron in warm milk for 10 minutes and drizzle a little over each serving.'],
      ['Chicken and Golden Raisin Biryani', '1/4 cup golden raisins', 'Soak the raisins in hot water for 5 minutes, drain and fold into the rice.'],
    ],
  },
  {
    cuisine: 'Chinese', tag: 'FriedRice', photo: 35071826, minutes: 15, servings: 3,
    ingredients: ['3 cups chilled cooked rice', '1 carrot, diced', '1 cup peas', '2 tbsp light soy sauce', '2 tbsp neutral oil', '3 scallions, sliced'],
    steps: [
      ['Heat the wok', 'Preheat a wide pan. Stir-fry the carrot and peas in the oil until just tender.'],
      ['Fry the rice', 'Add the rice, break up the clumps and fry until hot. Toss with soy sauce and scallions.'],
    ],
    variations: [
      ['Egg and Scallion Fried Rice', '2 eggs', 'Push the rice aside, scramble the eggs in the open space and fold them through the rice.'],
      ['Sweetcorn Fried Rice', '3/4 cup sweetcorn', 'Add the sweetcorn and toss over high heat for another minute.'],
      ['Chilli Crisp Fried Rice', '1 tbsp chilli crisp', 'Divide the fried rice into bowls and spoon chilli crisp over the top.'],
      ['Ginger and Tofu Fried Rice', '150 g firm tofu and 1 tsp grated ginger', 'Brown small cubes of tofu in another pan. Toss them into the rice with the ginger.'],
      ['Pineapple Fried Rice', '1/2 cup diced fresh pineapple', 'Sear the pineapple in a hot pan and fold the golden pieces through the rice.'],
    ],
  },
  {
    cuisine: 'Bangladeshi', tag: 'FishCurry', photo: 35532828, minutes: 35, servings: 4,
    ingredients: ['500 g firm white fish, cut into portions', '1 onion, sliced', '2 tomatoes, chopped', '1 tsp turmeric', '1 tsp ground coriander', '2 tbsp oil', 'Salt to taste'],
    steps: [
      ['Build the sauce', 'Soften onion in oil, add the spices and tomatoes, then simmer with half a cup of water for 10 minutes.'],
      ['Cook the fish', 'Slip the fish into the sauce in a single layer. Cover and simmer gently until the fish flakes, 6–10 minutes depending on thickness.'],
    ],
    variations: [
      ['Cilantro Fish Jhol', '1/4 cup chopped cilantro', 'Finish with chopped cilantro and spoon the sauce over steamed rice.'],
      ['Green Chilli Fish Curry', '2 green chillies', 'Slit the chillies and let them infuse the hot sauce for 2 minutes before serving.'],
      ['Coconut Fish Curry', '1/2 cup coconut milk', 'Move the cooked fish to a plate, warm the coconut milk in the sauce and pour it over the fish.'],
      ['Tamarind Tomato Fish Curry', '1 tsp tamarind concentrate', 'Thin the tamarind with a spoonful of hot sauce and stir it into the curry.'],
      ['Lime and Ginger Fish Jhol', '1 lime and 1 tbsp fresh ginger', 'Top with fine ginger matchsticks and serve with lime wedges.'],
    ],
  },
  {
    cuisine: 'Italian', tag: 'TrayBake', photo: 5741440, minutes: 25, servings: 2,
    ingredients: ['2 salmon fillets', '1 tbsp olive oil', '1 lemon', '1/4 tsp black pepper', 'Salt to taste'],
    steps: [
      ['Prepare the tray', 'Heat the oven to 200°C. Put the salmon skin-side down on a lined tray and season it with oil, salt and pepper.'],
      ['Roast', 'Bake for 10–15 minutes, until the fish flakes easily. Squeeze half the lemon over the fillets.'],
    ],
    variations: [
      ['Dill and Lemon Baked Salmon', '2 tbsp fresh dill', 'Scatter chopped dill over the fish and serve with the remaining lemon.'],
      ['Capers and Parsley Salmon', '1 tbsp capers and 2 tbsp parsley', 'Rinse the capers and scatter over the fillets with chopped parsley.'],
      ['Mustard Yogurt Salmon', '1 tsp Dijon mustard and 1/4 cup yogurt', 'Mix the mustard and yogurt and serve it alongside the fish.'],
      ['Salmon with Tomato Relish', '1/2 cup cherry tomatoes and 1 tbsp basil', 'Quarter the tomatoes and toss with torn basil and the remaining lemon juice. Spoon over the fish.'],
      ['Paprika Salmon with Charred Lemon', '1/2 tsp smoked paprika and 1 extra lemon', 'Sear the lemon halves cut-side down and dust the salmon lightly with paprika.'],
    ],
  },
  {
    cuisine: 'Desserts', tag: 'Baking', photo: 36590625, minutes: 55, servings: 8,
    ingredients: ['200 g plain flour', '2 tsp baking powder', '125 g sugar', '2 eggs', '100 ml neutral oil', '120 g plain yogurt', '1 pinch salt'],
    steps: [
      ['Mix the batter', 'Heat oven to 175°C. Whisk sugar, eggs, oil and yogurt, then fold in the flour, baking powder and salt just until combined.'],
      ['Bake the loaf', 'Pour into a lined 20 cm loaf tin. Bake for 35–42 minutes or until a skewer comes out clean. Cool in the tin for 10 minutes before turning out.'],
    ],
    variations: [
      ['Lemon Yogurt Loaf', '1 lemon and 2 tbsp icing sugar', 'Mix lemon juice with the icing sugar and brush the glaze over the cooled loaf.'],
      ['Orange Cardamom Loaf', '1 orange and 1/4 tsp ground cardamom', 'Steep orange zest and cardamom in 2 tbsp warm orange juice, then brush over the warm loaf.'],
      ['Honey Pistachio Loaf', '2 tbsp honey and 1/4 cup pistachios', 'Drizzle the cooled loaf with honey and scatter chopped pistachios over the top.'],
      ['Coconut Yogurt Loaf', '1/3 cup desiccated coconut and 2 tbsp honey', 'Toast the coconut. Brush the cooled loaf with honey and add the toasted coconut.'],
      ['Jam and Yogurt Tea Cake', '1/4 cup strawberry jam', 'Warm the jam until loose, spread over the cooled loaf and slice when set.'],
    ],
  },
  {
    cuisine: 'Desserts', tag: 'Cookies', photo: 36227016, minutes: 25, servings: 12,
    ingredients: ['115 g softened butter', '100 g light brown sugar', '1 egg', '160 g plain flour', '1/2 tsp baking soda', '80 g chocolate chips', '1 pinch salt'],
    steps: [
      ['Make the dough', 'Beat butter and sugar. Beat in the egg, then mix in flour, baking soda, salt and chocolate chips.'],
      ['Bake and cool', 'Scoop 12 portions onto lined trays and bake at 175°C for 10–12 minutes. Let them firm up on the tray.'],
    ],
    variations: [
      ['Sea Salt Chocolate Chip Cookies', '1/2 tsp flaky sea salt', 'Finish the warm cookies with a few flakes of sea salt.'],
      ['Chocolate Cookies with Toasted Almonds', '1/4 cup flaked almonds and 30 g dark chocolate', 'Melt the dark chocolate, drizzle it over cooled cookies and add toasted almonds.'],
      ['Mocha Drizzle Chocolate Cookies', '1 tsp instant coffee and 1/4 cup icing sugar', 'Dissolve the coffee in 1 tsp hot water and mix with the icing sugar. Drizzle over cooled cookies.'],
      ['Orange Chocolate Cookies', '1 orange and 1/4 cup icing sugar', 'Mix the sugar with a little orange juice and zest, then drizzle over cooled cookies.'],
      ['Double Chocolate Dipped Cookies', '60 g dark chocolate', 'Dip half of each cooled cookie in melted chocolate and let it set on parchment.'],
    ],
  },
  {
    cuisine: 'Chinese', tag: 'QuickMeal', photo: 28895981, minutes: 20, servings: 3,
    ingredients: ['250 g wheat noodles', '1 bell pepper, sliced', '2 cups shredded cabbage', '2 tbsp soy sauce', '1 tbsp rice vinegar', '2 tbsp neutral oil'],
    steps: [
      ['Prep the noodles', 'Boil the noodles according to the packet. Drain well and mix the soy sauce and vinegar in a cup.'],
      ['Stir-fry', 'Cook the pepper and cabbage in hot oil for 3 minutes. Add noodles and sauce and toss until evenly coated.'],
    ],
    variations: [
      ['Sesame Cabbage Noodles', '1 tbsp toasted sesame seeds and 1 tsp sesame oil', 'Add sesame oil off the heat and scatter sesame seeds over the bowls.'],
      ['Peanut Lime Stir-Fried Noodles', '2 tbsp peanut butter and 1 lime', 'Whisk peanut butter with lime juice and 2 tbsp warm water. Toss it through the noodles.'],
      ['Ginger Mushroom Noodles', '150 g sliced mushrooms and 1 tsp grated ginger', 'Sear the mushrooms on high heat, then toss them with ginger and add them to the noodles.'],
      ['Chilli Garlic Wok Noodles', '2 garlic cloves and 1 tsp chilli flakes', 'Sizzle minced garlic and chilli flakes in a little oil and toss them into the noodles.'],
      ['Scallion and Egg Noodles', '2 eggs and 3 scallions', 'Make a thin omelette, slice it into strips and fold it in with the sliced scallions.'],
    ],
  },
  {
    cuisine: 'Chinese', tag: 'Dumplings', photo: 7287712, minutes: 35, servings: 4,
    ingredients: ['20 dumpling wrappers', '2 cups finely chopped cabbage', '150 g chopped shiitake mushrooms', '1 tsp grated ginger', '1 tbsp soy sauce', '1 tbsp neutral oil'],
    steps: [
      ['Fill the wrappers', 'Cook the cabbage and mushrooms in a little oil until fairly dry. Add ginger and soy sauce. Cool, then spoon the mixture into the wrappers and seal with water.'],
      ['Pan-steam', 'Brown the bottoms in oil, add 1/4 cup water and cover for 5 minutes. Uncover and cook until the remaining water evaporates.'],
    ],
    variations: [
      ['Ginger Dumplings with Black Vinegar', '2 tbsp black vinegar and 1 tsp grated ginger', 'Combine vinegar and ginger in a small dipping dish.'],
      ['Sesame Mushroom Potstickers', '1 tbsp toasted sesame seeds and 1 tsp sesame oil', 'Finish with a little sesame oil and sprinkle toasted sesame seeds on top.'],
      ['Scallion Dumplings with Lime', '2 scallions and 1 lime', 'Top with thinly sliced scallions and serve lime wedges alongside.'],
      ['Chilli Crisp Mushroom Dumplings', '1 tbsp chilli crisp', 'Spoon chilli crisp over the hot dumplings or serve it on the side.'],
      ['Sweet Soy Cabbage Potstickers', '1 tbsp soy sauce and 1 tsp brown sugar', 'Stir the sugar into soy sauce with a teaspoon of warm water and use it as a dip.'],
    ],
  },
  {
    cuisine: 'Street Food', tag: 'Wraps', photo: 2903387, minutes: 25, servings: 4,
    ingredients: ['4 flatbreads', '2 cups sliced bell peppers', '1 onion, sliced', '1 tsp ground cumin', '1 tbsp oil', '1/2 cup plain yogurt', 'Salt to taste'],
    steps: [
      ['Sear the vegetables', 'Fry the peppers and onion over high heat until lightly charred. Season with cumin and salt.'],
      ['Warm the flatbreads', 'Warm the breads on a dry skillet. Spread with yogurt and divide the vegetables between them.'],
    ],
    variations: [
      ['Chickpea and Pepper Flatbread Wraps', '1 can chickpeas, drained', 'Warm the chickpeas, crush them lightly and tuck them into the wraps with the peppers.'],
      ['Mint Cucumber Pepper Wraps', '1/2 cucumber and 1/4 cup mint', 'Add thin cucumber slices and torn mint, then roll the warm flatbreads.'],
      ['Paneer and Pepper Rolls', '200 g paneer', 'Sear paneer strips in a hot pan until golden, add to the peppers and roll up.'],
      ['Egg and Cumin Pepper Wraps', '3 eggs', 'Scramble the eggs until set, spoon them over the peppers and roll.'],
      ['Pickled Onion Pepper Rolls', '1/2 red onion and 2 tbsp lime juice', 'Soak thin onion slices in lime juice for 10 minutes, then drain and add to the wraps.'],
    ],
  },
  {
    cuisine: 'Street Food', tag: 'Snacks', photo: 38878148, minutes: 40, servings: 4,
    ingredients: ['750 g potatoes', '2 tbsp oil', '1 tbsp cornflour', '1 tsp paprika', 'Salt to taste'],
    steps: [
      ['Coat the wedges', 'Heat oven to 220°C. Cut the potatoes into wedges, rinse and pat dry. Toss with oil, cornflour, paprika and salt.'],
      ['Roast until crisp', 'Spread in one layer and roast for 25–30 minutes, turning halfway.'],
    ],
    variations: [
      ['Chaat Masala Potato Wedges', '1 tsp chaat masala and 1 lime', 'Toss the hot wedges with chaat masala and serve with lime.'],
      ['Garlic Parsley Wedges', '1 garlic clove and 2 tbsp parsley', 'Grate the garlic finely and toss it with the hot wedges and chopped parsley.'],
      ['Chilli-Lime Potato Wedges', '1/2 tsp chilli flakes and 1 lime', 'Scatter chilli flakes onto the wedges and finish with lime zest.'],
      ['Crispy Wedges with Cumin Yogurt', '1/2 cup plain yogurt and 1/2 tsp ground cumin', 'Stir cumin into the yogurt and serve as a dip.'],
      ['Sesame Paprika Wedges', '1 tbsp toasted sesame seeds', 'Sprinkle the toasted seeds over the hot wedges before serving.'],
    ],
  },
  {
    cuisine: 'Desserts', tag: 'Breakfast', photo: 12964158, minutes: 20, servings: 3,
    ingredients: ['1 ripe banana', '1 egg', '1 cup milk', '1 cup plain flour', '1 1/2 tsp baking powder', '1 tsp oil'],
    steps: [
      ['Whisk the batter', 'Mash the banana, whisk in the egg and milk, and stir in the flour and baking powder just until combined.'],
      ['Cook the pancakes', 'Drop small ladlefuls into a lightly oiled pan. Flip when the edges set and bubbles appear, then cook the other side until golden.'],
    ],
    variations: [
      ['Cinnamon Banana Pancakes', '1/2 tsp cinnamon and 1 tbsp honey', 'Dust the warm stack with cinnamon and drizzle with honey.'],
      ['Banana Pancakes with Berry Compote', '1 cup mixed berries', 'Simmer the berries with a splash of water until saucy and spoon them over the stack.'],
      ['Banana and Peanut Butter Pancakes', '2 tbsp peanut butter', 'Loosen the peanut butter with a teaspoon of warm water and drizzle it over the pancakes.'],
      ['Banana Pancakes with Date Syrup', '2 tbsp date syrup and 2 tbsp walnuts', 'Add the date syrup and a handful of chopped toasted walnuts.'],
      ['Coconut Banana Pancakes', '1/4 cup coconut flakes', 'Toast the coconut flakes in a dry pan and scatter them over the pancakes.'],
    ],
  },
  {
    cuisine: 'Street Food', tag: 'QuickMeal', photo: 5591717, minutes: 10, servings: 2,
    ingredients: ['2 slices sourdough', '1 ripe avocado', '2 eggs', '1 tsp oil', '1/2 lemon', 'Salt and pepper to taste'],
    steps: [
      ['Prep the toast', 'Toast the sourdough. Mash the avocado with lemon juice and a pinch of salt and spread it on the toast.'],
      ['Fry the eggs', 'Fry the eggs in oil until the whites are set. Season them and place one on each toast.'],
    ],
    variations: [
      ['Chilli Flake Avocado and Egg Toast', '1/4 tsp chilli flakes', 'Finish the eggs with chilli flakes while the toast is warm.'],
      ['Sesame Egg and Avocado Toast', '1 tsp toasted sesame seeds', 'Sprinkle toasted sesame seeds over the eggs.'],
      ['Tomato Avocado Egg Toast', '1/2 cup cherry tomatoes', 'Quarter the tomatoes and spoon them over the toast.'],
      ['Herbed Avocado Breakfast Toast', '2 tbsp chopped cilantro and chives', 'Scatter the cilantro and chives over the eggs.'],
      ['Feta and Avocado Egg Toast', '40 g feta', 'Crumble the feta over the two toasts before serving.'],
    ],
  },
  {
    cuisine: 'Desserts', tag: 'Drinks', photo: 6493405, minutes: 10, servings: 2,
    ingredients: ['2 cups chopped ripe mango', '1 cup chilled plain yogurt', '1/2 cup cold water', '4 ice cubes'],
    steps: [
      ['Blend the lassi', 'Blend the mango, yogurt, water and ice until smooth.'],
      ['Adjust the texture', 'Add a splash of cold water if it is too thick and divide between two glasses.'],
    ],
    variations: [
      ['Cardamom Mango Lassi', '1/4 tsp ground cardamom', 'Stir in the cardamom and serve chilled.'],
      ['Mango and Mint Lassi', '6 mint leaves', 'Lightly crush mint leaves between your palms and add them to the glasses.'],
      ['Mango Ginger Yogurt Cooler', '1 tsp grated ginger', 'Blend the ginger into the lassi for a few extra seconds.'],
      ['Coconut Mango Lassi', '1/4 cup coconut milk', 'Swirl coconut milk into each glass before serving.'],
      ['Mango Lime Lassi', '1 lime', 'Stir in half the lime juice, taste and add more as needed.'],
    ],
  },
  {
    cuisine: 'Desserts', tag: 'Sweets', photo: 8053828, minutes: 45, servings: 6,
    ingredients: ['1/2 cup short-grain rice', '1 litre whole milk', '1/4 cup sugar', '3 cardamom pods, cracked', '1 pinch salt'],
    steps: [
      ['Simmer the rice', 'Rinse the rice and bring it to a gentle simmer with milk and cardamom. Cook about 35 minutes, stirring often.'],
      ['Sweeten and portion', 'Remove the cardamom pods. Stir in sugar and a pinch of salt, then spoon into bowls.'],
    ],
    variations: [
      ['Pistachio and Cardamom Payesh', '1/4 cup unsalted pistachios', 'Scatter chopped pistachios over the rice pudding.'],
      ['Date Syrup Payesh', '2 tbsp date syrup', 'Drizzle date syrup onto the warm pudding and serve.'],
      ['Orange Rice Pudding', '1 orange', 'Stir in finely grated orange zest after removing the pudding from the heat.'],
      ['Coconut and Almond Payesh', '2 tbsp coconut flakes and 2 tbsp sliced almonds', 'Toast the coconut and almonds in a dry pan, then sprinkle over the bowls.'],
      ['Cinnamon and Raisin Rice Pudding', '1/4 cup raisins and 1/4 tsp ground cinnamon', 'Soak the raisins in hot water, drain, add to the pudding and dust with cinnamon.'],
    ],
  },
  {
    cuisine: 'Mughlai', tag: 'Grilling', photo: 37650416, minutes: 45, servings: 4,
    ingredients: ['600 g boneless chicken thighs', '1/2 cup plain yogurt', '1 tbsp lemon juice', '1 tsp ground cumin', '1 tsp paprika', '1 tbsp oil', 'Salt to taste'],
    steps: [
      ['Marinate and skewer', 'Cut the chicken into even pieces. Combine yogurt, lemon juice, cumin, paprika, oil and salt. Coat the chicken and chill for 20 minutes before threading.'],
      ['Grill', 'Cook on a hot grill or griddle, turning regularly until browned and cooked through.'],
    ],
    variations: [
      ['Mint Yogurt Chicken Skewers', '1/2 cup extra yogurt and 1/4 cup mint', 'Mix chopped mint into the fresh yogurt and serve alongside the skewers.'],
      ['Garlic-Lime Chicken Skewers', '1 lime and 1 garlic clove', 'Grate the garlic into the lime juice and spoon a little over the grilled chicken.'],
      ['Chicken Skewers with Cucumber Relish', '1/2 cucumber and 1 tbsp lemon juice', 'Dice the cucumber and toss it with lemon juice to serve beside the skewers.'],
      ['Chilli-Honey Chicken Skewers', '1 tbsp honey and 1/4 tsp chilli flakes', 'Warm the honey and chilli together and brush the cooked skewers lightly.'],
      ['Chicken Skewers with Charred Peppers', '1 red bell pepper', 'Grill the pepper separately until tender and serve in strips with the chicken.'],
    ],
  },
  {
    cuisine: 'Italian', tag: 'Bread', photo: 30666827, minutes: 110, servings: 8,
    ingredients: ['400 g bread flour', '310 ml lukewarm water', '7 g instant yeast', '1 tsp fine salt', '4 tbsp olive oil'],
    steps: [
      ['Mix and rise', 'Mix flour, yeast, water and fine salt into a sticky dough. Fold several times with damp hands and leave covered until puffy, about 45 minutes.'],
      ['Bake the focaccia', 'Stretch the dough into an oiled tray and rest for 20 minutes. Dimple with oiled fingertips and bake at 220°C for 20–25 minutes until golden.'],
    ],
    variations: [
      ['Rosemary and Sea Salt Focaccia', '1 tbsp chopped rosemary and 1 tsp flaky salt', 'Brush the hot bread with a little oil and finish with rosemary and salt.'],
      ['Tomato Basil Focaccia', '8 cherry tomatoes and 4 basil leaves', 'Blister halved tomatoes in a skillet and spoon them over the bread with torn basil.'],
      ['Roasted Garlic Focaccia', '1 small head of garlic', 'Roast the garlic until soft, squeeze out the cloves and spread them onto warm slices.'],
      ['Olive and Oregano Focaccia', '60 g pitted olives and 1/2 tsp dried oregano', 'Chop the olives and mix them with oregano and a little oil to spoon over each piece.'],
      ['Caramelized Onion Focaccia', '2 onions, thinly sliced', 'Cook the onions slowly in a little oil until browned and serve spooned onto the bread.'],
    ],
  },
  {
    cuisine: 'Bangladeshi', tag: 'Salads', photo: 16849912, minutes: 15, servings: 4,
    ingredients: ['1 large cucumber', '2 firm tomatoes', '1 small red onion', '1 lime', '1 tbsp oil', 'Salt and pepper to taste'],
    steps: [
      ['Chop the vegetables', 'Dice the cucumber and tomatoes, then slice the onion thinly.'],
      ['Dress the salad', 'Toss with lime juice, oil, salt and pepper just before serving.'],
    ],
    variations: [
      ['Cucumber Salad with Fresh Mint', '1/4 cup mint', 'Fold in torn mint leaves just before serving.'],
      ['Chickpea and Cucumber Kachumber', '1 can chickpeas, drained', 'Fold the rinsed chickpeas into the dressed vegetables.'],
      ['Green Chilli Cucumber Salad', '1 green chilli', 'Slice the chilli very thinly and mix it through the salad.'],
      ['Toasted Peanut Kachumber', '1/4 cup unsalted roasted peanuts', 'Crush the peanuts roughly and scatter them over the salad.'],
      ['Radish and Lime Kachumber', '5 radishes', 'Slice the radishes thinly and toss them in with an extra squeeze of lime.'],
    ],
  },
  {
    cuisine: 'Italian', tag: 'Soup', photo: 21517338, minutes: 35, servings: 4,
    ingredients: ['1 onion, chopped', '2 carrots, diced', '2 celery stalks, diced', '2 potatoes, diced', '1 litre vegetable stock', '1 tbsp olive oil', 'Black pepper to taste'],
    steps: [
      ['Soften the aromatics', 'Cook onion, carrot and celery in the oil until the onion is translucent.'],
      ['Simmer the soup', 'Add potatoes and stock and simmer until the potatoes are tender, about 18 minutes. Season to taste.'],
    ],
    variations: [
      ['White Bean Vegetable Soup', '1 can white beans, drained', 'Add the beans and heat through for 3 minutes before serving.'],
      ['Lemon Parsley Garden Soup', '1/2 lemon and 1/4 cup flat-leaf parsley', 'Stir lemon juice and chopped parsley into the soup off the heat.'],
      ['Tomato and Spinach Vegetable Soup', '1 cup crushed tomatoes and 1 cup baby spinach', 'Simmer the soup with the tomatoes for another 5 minutes, then stir in the spinach to wilt.'],
      ['Basil Pasta Vegetable Soup', '100 g small pasta and 1/4 cup basil', 'Cook and drain the pasta separately. Add to the bowls with torn basil and ladle hot soup on top.'],
      ['Broccoli and Potato Garden Soup', '1 cup small broccoli florets', 'Simmer the florets in the soup for 4 minutes until bright green and tender.'],
    ],
  },
];
