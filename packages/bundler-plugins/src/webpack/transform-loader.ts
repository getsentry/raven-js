import { createTransformLoader, type TransformLoaderOptions } from '../rewriter/transform-loader';

export default createTransformLoader<TransformLoaderOptions>(options => options.rewriter);
