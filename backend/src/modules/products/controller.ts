import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth';
import * as productService from './service';
import * as images from './images';
import { shopConfig } from '../../config/shop';

export const listProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { products, meta } = await productService.listProducts(
      req.query as any,
      req.user!.branchId
    );
    res.json({ success: true, data: products, meta });
  } catch (error) {
    next(error);
  }
};

export const getInventoryValuation = async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = await productService.getInventoryValuation();
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const getProductById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const product = await productService.getProductById(parseInt(req.params.id, 10));
    res.json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
};

export const createProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const product = await productService.createProduct(
      req.body,
      req.user!.userId,
      req.user!.branchId
    );
    res.status(201).json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
};

export const updateProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const product = await productService.updateProduct(parseInt(req.params.id, 10), req.body);
    res.json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
};

export const deleteProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await productService.deleteProduct(parseInt(req.params.id, 10));
    res.json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

export const addVariant = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const variant = await productService.addVariant(parseInt(req.params.id, 10), req.body);
    res.status(201).json({ success: true, data: variant });
  } catch (error) {
    next(error);
  }
};

export const updateVariant = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const variant = await productService.updateVariant(
      parseInt(req.params.id, 10),
      parseInt(req.params.variantId, 10),
      req.body,
      { userId: req.user!.userId, branchId: req.user!.branchId },
    );
    res.json({ success: true, data: variant });
  } catch (error) {
    next(error);
  }
};

export const bulkCreateVariants = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await productService.bulkCreateVariants(
      parseInt(req.params.id, 10),
      req.body,
      req.user!.userId,
      req.user!.branchId
    );
    const parts: string[] = [];
    if (result.created.length) parts.push(`Created ${result.created.length}`);
    if (result.incremented.length) parts.push(`restocked ${result.incremented.length}`);
    if (result.skipped.length) parts.push(`skipped ${result.skipped.length}`);
    res.status(201).json({
      success: true,
      data: result,
      message: parts.join(', ') || 'No changes',
    });
  } catch (error) {
    next(error);
  }
};

export const deleteVariant = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await productService.deleteVariant(
      parseInt(req.params.id, 10),
      parseInt(req.params.variantId, 10),
    );
    res.json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

const productId = (req: AuthRequest) => parseInt(req.params.id, 10);
const imageId = (req: AuthRequest) => parseInt(req.params.imageId, 10);

export const listImages = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({
      success: true,
      data: await images.listImages(productId(req)),
      meta: { shopUrl: shopConfig.identity.siteUrl },
    });
  } catch (error) {
    next(error);
  }
};

export const addImage = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const image = await images.addImage(productId(req), req.file!.buffer, req.body.alt, undefined, req.body.color);
    res.status(201).json({ success: true, data: image });
  } catch (error) {
    next(error);
  }
};

export const updateImage = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await images.updateImage(productId(req), imageId(req), req.body) });
  } catch (error) {
    next(error);
  }
};

export const reorderImages = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await images.reorderImages(productId(req), req.body.ids) });
  } catch (error) {
    next(error);
  }
};

export const deleteImage = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await images.deleteImage(productId(req), imageId(req)) });
  } catch (error) {
    next(error);
  }
};
