import { createMulterUpload, getUploadDirectory } from '../../../../config/multer';

export const marketplaceOfferImageUpload = createMulterUpload({
    directory: getUploadDirectory('.staging', 'marketplace-offers'),
    allowedTypes: { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' },
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
}).single('image');
