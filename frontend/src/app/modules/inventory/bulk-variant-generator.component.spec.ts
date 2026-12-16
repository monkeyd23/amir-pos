import { SimpleChange } from '@angular/core';
import { BulkVariantGeneratorComponent } from './bulk-variant-generator.component';

/** KAN-36: the generator's price must follow the Sale Price typed in Pricing. */
describe('BulkVariantGeneratorComponent sale price', () => {
  let c: BulkVariantGeneratorComponent;

  const typeSalePrice = (value: number | null) => {
    const prev = c.defaultPrice;
    c.defaultPrice = value;
    c.ngOnChanges({ defaultPrice: new SimpleChange(prev, value, false) });
  };

  beforeEach(() => {
    c = new BulkVariantGeneratorComponent({} as any, {} as any);
  });

  it('follows the Sale Price keystroke by keystroke', () => {
    for (const v of [9, 99, 999]) typeSalePrice(v);
    expect(c.flatPrice).toBe(999);
    expect(c.stepBase).toBe(999);
  });

  it('keeps following after the Sale Price box is emptied and retyped', () => {
    // 999 backspaced to empty leaves "9" standing just before the box empties.
    for (const v of [999, 99, 9, null, 1, 12, 129, 1299]) typeSalePrice(v);
    expect(c.flatPrice).toBe(1299);
    expect(c.stepBase).toBe(1299);
  });

  it('stops following once a price is typed in the generator itself', () => {
    typeSalePrice(999);
    c.flatPrice = 850;
    c.onFlatPriceEdited();
    typeSalePrice(1299);
    expect(c.flatPrice).toBe(850);
    expect(c.stepBase).toBe(1299);
  });

  it('follows again when the generator price is cleared', () => {
    typeSalePrice(999);
    c.flatPrice = 850;
    c.onFlatPriceEdited();
    (c as { flatPrice: number | null }).flatPrice = null;
    c.onFlatPriceEdited();
    expect(c.flatPrice).toBe(999);
    typeSalePrice(1299);
    expect(c.flatPrice).toBe(1299);
  });
});
