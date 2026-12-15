import { matchesSearch } from './searchMatch';

describe('matchesSearch', () => {
  it('finds a name across odd spacing from a PDF import', () => {
    expect(matchesSearch('cloth tape', '2"  Cloth Tape')).toBe(true);
    expect(matchesSearch('cloth tape', '2"\u00A0Cloth\u00A0Tape')).toBe(true);
    expect(matchesSearch('cloth  tape ', '2" Cloth Tape')).toBe(true);
  });
  it('matches words in any order and across fields', () => {
    expect(matchesSearch('cloth tape', 'Tape, Cloth 2"')).toBe(true);
    expect(matchesSearch('tape truck', '2" Cloth Tape', 'Expendables', 'Truck 1')).toBe(true);
  });
  it('treats curly and straight inch marks alike', () => {
    expect(matchesSearch('2" cloth', '2\u201D Cloth Tape')).toBe(true);
    expect(matchesSearch('2\u201D cloth', '2" Cloth Tape')).toBe(true);
  });
  it('still needs every word', () => {
    expect(matchesSearch('cloth tape', 'Paper Tape')).toBe(false);
    expect(matchesSearch('', 'anything')).toBe(true);
  });
});
