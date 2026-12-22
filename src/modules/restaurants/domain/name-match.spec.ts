import { matchScore } from './name-match';

describe('matchScore', () => {
  it.each([
    ['restaurantes-gonel', 'Restaurantes Gonel'],
    ['restaurantesgonel', 'Restaurantes Gonel'],
    ['Cafe nunez', 'Café Núñez'],
    ['restarantes gonel', 'Restaurantes Gonel'],
    ['restaurante gonnel', 'Restaurantes Gonel'],
    ['gnoel', 'Restaurantes Gonel'],
    ['belifets', 'Belifest'],
    ['fest', 'Belifest'],
    ['pizeria', 'Pizzerias Don Juan'],
    ['belfes', 'Belifest'],
  ])('finds %s in %s', (query, name) => {
    expect(matchScore(query, name)).not.toBeNull();
  });

  it.each([
    ['pizza', 'Restaurantes Gonel'],
    ['restaurantes perez', 'Restaurantes Gonel'],
    ['sol', 'Sal y Pimienta'],
    ['%%', 'Belifest'],
  ])('does not match %s with %s', (query, name) => {
    expect(matchScore(query, name)).toBeNull();
  });

  it('ranks a prefix above a middle match and above a typo', () => {
    expect(matchScore('bel', 'Bela Vista')).toBe(0);
    expect(matchScore('bel', 'Casa Bela')).toBe(1);
    expect(matchScore('vosta', 'Bela Vista')).toBe(2);
    expect(matchScore('bar polo', 'Polo Bar')).toBeLessThan(
      matchScore('bar polo', 'Bar Bolo') as number,
    );
  });
});
